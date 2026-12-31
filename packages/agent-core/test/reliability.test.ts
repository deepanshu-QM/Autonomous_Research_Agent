import { expect, it, vi } from 'vitest';
import { LLMGateway, LLMError, type LLMProvider } from '@research/llm';
import { FallbackManager, Reliability } from '@research/reliability';
import {
  AgentOrchestrator,
  CheckpointManager,
  MemoryRepository,
  MemoryManager,
  contextConfig,
  type LongTermMemoryRepository,
  type OrchestratorOptions,
} from '../src/index.ts';
import { ToolRegistry, ToolDispatcher, calculator } from '@research/tools';
import { scenario } from '../../../apps/playground/src/scenario.ts';

const goal = 'Add 2 and 3 then double';
const runtime = () =>
  new Reliability({ retry: { attempts: 3, baseMs: 1, jitter: false }, tracing: 'memory' });
function agent(provider: LLMProvider, options: Partial<OrchestratorOptions> = {}) {
  const registry = new ToolRegistry();
  registry.register(calculator);
  return new AgentOrchestrator({
    gateway: new LLMGateway(provider, 3000),
    dispatcher: new ToolDispatcher(registry),
    permissions: new Set(['calculator:execute']),
    ...options,
  });
}
const fail = (status: number) => new LLMError('PROVIDER_ERROR', 'private', { status });
it('admits every physical inference against the shared budget and bounds task retries', async () => {
  const rt = runtime();
  const provider = scenario('success');
  const run = vi.fn(async () => {
    throw fail(503);
  });
  provider.generateWithTools = run;
  const r = await rt.run((signal) => agent(provider, { config: { maxLLMCalls: 3 } }).run(goal, signal));
  expect(r.terminationReason).toBe('max_llm_calls');
  expect(run).toHaveBeenCalledTimes(2);
  expect(r.metrics.llm.inferenceCalls).toBe(3);
  expect(r.metrics.retries).toBe(0);
  await rt.shutdown();
});
it('charges a recovered call exactly once per attempt and links execution spans', async () => {
  const rt = runtime(),
    provider = scenario('success');
  const fn = vi.fn(provider.generateWithTools!).mockRejectedValueOnce(fail(503));
  provider.generateWithTools = fn;
  const r = await rt.run((signal) => agent(provider).run(goal, signal));
  expect(r.status).toBe('completed');
  expect(r.metrics.llm.inferenceCalls).toBe(8);
  expect(rt.metrics('inference').recovered).toBe(1);
  const spans = rt.telemetry.memory.getFinishedSpans();

  expect(spans.map((s) => s.name)).toEqual(
    expect.arrayContaining([
      'planning',
      'context',
      'scheduling',
      'task',
      'inference',
      'tool',
      'retry',
      'evaluation',
    ]),
  );
  expect(spans.find((s) => s.name === 'tool')?.attributes.taskId).toBe('T1');
  await rt.shutdown();
});
it('does not replan or retry denied inference', async () => {
  const rt = runtime();
  const provider = scenario('success');
  const fn = vi.fn(async () => {
    throw fail(403);
  });
  provider.generateWithTools = fn;
  const r = await rt.run((signal) => agent(provider).run(goal, signal));
  expect(fn).toHaveBeenCalledOnce();
  expect(r.terminationReason).toBe('authorization');
  expect(r.metrics.replans).toBe(0);
  await rt.shutdown();
});
it('pauses durable work after bounded dependency failure then resumes with remaining calls', async () => {
  const rt = runtime();
  const repo = new MemoryRepository(),
    manager = new CheckpointManager(repo);
  const id = await manager.create(goal);
  const broken = scenario('success');
  broken.generateWithTools = async () => {
    throw fail(500);
  };
  await expect(
    rt.run((signal) => agent(broken).resume(manager, id, signal), undefined, id),
  ).rejects.toMatchObject({ category: 'provider' });
  expect((await repo.read(id)).status).toBe('interrupted');
  const healthy = scenario('success');
  const result = await rt.run((signal) => agent(healthy).resume(manager, id, signal), undefined, id);
  expect(result.status).toBe('completed');
  expect(result.metrics.llm.inferenceCalls).toBe(10);
  await rt.shutdown();
});
it('marks loss of optional memory as degraded while retaining verified results', async () => {
  const rt = runtime();
  const repo = {
    async candidates() {
      throw Error('offline');
    },
    async storage() {
      return 0;
    },
  } as unknown as LongTermMemoryRepository;
  const memory = new MemoryManager(repo, { kind: 'user', owner: 'test', project: 'demo' }, undefined, {
    mode: 'lexical',
    extractions: 0,
  });
  const r = await rt.run((signal) => agent(scenario('success'), { memory }).run(goal, signal));
  expect(r.status).toBe('partial');
  expect(r.answer).toContain('10');
  expect(r.degraded).toContain('memory');
  await rt.shutdown();
});
it('permits a compatible explicitly approved fallback while preserving budget accounting', async () => {
  const rt = new Reliability({ retry: { attempts: 1 } }),
    provider = scenario('success');
  provider.generateWithTools = async () => {
    throw fail(503);
  };
  const fallback = new FallbackManager(new LLMGateway(scenario('success'), 3000), {
    approved: true,
    local: true,
    structured: true,
    tools: true,
    window: 4096,
  });
  const result = await rt.run((signal) =>
    agent(provider, { context: { config: contextConfig(), fallback } }).run(goal, signal),
  );
  expect(result.degraded).toContain('fallback');
  expect(result.answer).toContain('10');
  expect(result.metrics.llm.inferenceCalls).toBe(11);
  expect(result.status).toBe('partial');
  await rt.shutdown();
});
