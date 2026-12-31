import {
  Reliability,
  reliabilityConfig,
  health,
  ollamaProbe,
  classify,
  ReliabilityError,
  Deadline,
  CircuitBreaker,
  Admission,
} from '@research/reliability';
import { connect } from '@research/database';
import { loadConfig } from '@research/llm';
import { AgentOrchestrator, CheckpointManager, MemoryRepository } from '@research/agent-core';
import { LLMGateway } from '@research/llm';
import { ToolDispatcher, ToolRegistry, calculator } from '@research/tools';
import { scenario } from './scenario.ts';

const command = process.argv[2] ?? 'demo';
async function main() {
  if (command === 'benchmark') return (await import('./reliability-benchmark.ts')).benchmark();
  const rt = new Reliability({
    ...reliabilityConfig(process.env),
    ...(command === 'trace' && { tracing: 'console', logging: 'info' }),
  });
  try {
    if (command === 'health') {
      const client = connect(process.env);
      const cfg = loadConfig(process.env);
      try {
        return await health(rt, [
          ollamaProbe(cfg.baseUrl, cfg.model),
          ollamaProbe(cfg.baseUrl, process.env.EMBEDDING_MODEL!, process.env.EMBEDDING_VERSION),
          { name: 'postgres', domain: 'database', required: true, check: client.health },
        ]);
      } finally {
        await client.close();
      }
    }
    if (command === 'recover') {
      const store = new MemoryRepository();
      const manager = new CheckpointManager(store);
      const id = await manager.create('Add 2 and 3 then double');
      const registry = new ToolRegistry();
      registry.register(calculator);
      const agent = new AgentOrchestrator({
        gateway: new LLMGateway(scenario('success'), 5000),
        dispatcher: new ToolDispatcher(registry),
        permissions: new Set(['calculator:execute']),
      });
      await manager
        .resume(id, new Set(['calculator']), async (s) => {
          await s.save(true);
          throw new ReliabilityError('shutdown');
        })
        .catch(() => {});
      const before = (await store.read(id)).status;
      const result = await rt.run((signal) => agent.resume(manager, id, signal), undefined, id);
      return { before, after: result.status };
    }
    if (!['demo', 'trace'].includes(command)) throw Error('Unknown command');
    const { FaultInjectionEngine } = await import('./fixtures/faults.ts');
    const demo = await rt.run(async (signal) => {
      const synthetic = new FaultInjectionEngine({ enabled: true, scenario: '503', times: 1 }, 'playground');
      let attempts = 0,
        permanent = 0;
      await rt.retrySafe(
        'inference',
        signal,
        () =>
          rt.operation('inference', signal, async (s) => {
            attempts++;
            await synthetic.hit(s);
          }),
        Date.now() + 5000,
      );
      const denied = await rt
        .retrySafe(
          'inference',
          signal,
          async () => {
            permanent++;
            throw new ReliabilityError('authentication');
          },
          Date.now() + 5000,
        )
        .catch((e) => classify(e).category);
      const states: string[] = ['closed'];
      let now = 0;
      const breaker = new CircuitBreaker(
        { threshold: 1, cooldownMs: 10 },
        () => now,
        (s) => states.push(s),
      );
      await breaker
        .run(async () => {
          throw new ReliabilityError('network');
        })
        .catch(() => {});
      const rejection = await breaker.run(async () => true).catch((e) => classify(e).category);
      now = 11;
      await breaker.run(async () => true);
      const gate = new Admission({ capacity: 1, queue: 0 });
      const deadline = new Deadline(1000, signal);
      const first = gate.run(deadline, async () => 1);
      const busy = await gate.run(deadline, async () => 2).catch((e) => classify(e).category);
      await first;
      const limited = await gate.run(deadline, async () => 3).catch((e) => classify(e).category);
      deadline.close();
      const short = new Deadline(10, signal);
      const timeout = await short.wait(() => new Promise<void>(() => {})).catch((e) => classify(e).category);
      short.close();
      const cancel = new Deadline(100, AbortSignal.abort());
      const cancelled = await cancel.wait(async () => true).catch((e) => classify(e).category);
      cancel.close();
      const optional = new FaultInjectionEngine(
        { enabled: true, scenario: 'memory', times: 1 },
        'playground',
      );
      const degraded = await rt
        .timed('memory', signal, (s) => optional.hit(s))
        .catch((e) => {
          rt.event('memory', 'degraded', classify(e).category);
          return 'memory omitted';
        });
      return { attempts, denied, permanent, states, rejection, busy, limited, timeout, cancelled, degraded };
    });
    return { demo, inference: rt.snapshot().inference };
  } finally {
    await rt.shutdown();
  }
}
try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (error) {
  console.error({ category: classify(error).category });
  process.exitCode = 1;
}
