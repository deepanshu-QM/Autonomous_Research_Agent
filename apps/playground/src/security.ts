import { securitySuite, securityBenchmark, fixtureSession } from '@research/evaluation';
import {
  EnvironmentCredentials,
  PolicyEngine,
  withSecurity,
  isolatedByteCount,
  type AuditRecord,
} from '@research/security';
import { LLMGateway, loadConfig, OllamaProvider } from '@research/llm';
import { calculator, ToolDispatcher, ToolRegistry } from '@research/tools';

async function main() {
  if (process.env.NODE_ENV === 'production') throw Error('Development only');
  const command = process.argv[2] ?? 'demo';
  const session = fixtureSession();
  const events: AuditRecord[] = [];
  session.audit = async (row) => {
    events.push(row);
  };
  const signal = new AbortController().signal;
  if (command === 'sandbox') {
    session.policy = new PolicyEngine({ version: 1, rules: [{ tool: 'byte_count', effect: 'allow' }] });
    return withSecurity(session, async () => ({
      bytes: await isolatedByteCount({ text: 'hello' }, signal, new Set(['text:analyze'])),
    }));
  }
  if (command === 'benchmark') {
    const cfg = loadConfig(process.env);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(cfg.baseUrl).hostname))
      throw Error('Local fixtures only');
    const gateway = new LLMGateway(
      new OllamaProvider({ ...cfg, temperature: 0, seed: 42, contextWindow: 4096, maxOutputTokens: 96 }),
      cfg.timeoutMs,
    );
    return { suite: await securitySuite(), qwen: await securityBenchmark(gateway) };
  }
  const registry = new ToolRegistry();
  registry.register(calculator);
  const dispatcher = new ToolDispatcher(registry);
  const call = { name: 'calculator', arguments: { operation: 'add', a: 2, b: 3 } };
  const allowed = await withSecurity(session, () =>
    dispatcher.execute(call, { signal, permissions: new Set(calculator.permissions) }),
  );
  const denied = await withSecurity(session, () =>
    dispatcher.execute(call, { signal, permissions: new Set() }),
  );
  const suite = await securitySuite();
  if (suite.failed.length || !suite.control || !allowed.success || denied.success) process.exitCode = 1;
  const adapter = new EnvironmentCredentials(
    new Map([
      [
        'fixture/demo',
        {
          variable: 'SYNTHETIC',
          async receive(value: string) {
            if (value !== 'local-fixture') throw Error('Unexpected value');
          },
        },
      ],
    ]),
    { SYNTHETIC: 'local-fixture' },
  );
  session.context.capabilities.push('credential:demo');
  await withSecurity(session, () => adapter.deliver({ tool: 'fixture', name: 'demo' }));
  return { allowed, denied, suite, events };
}
try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (e) {
  console.error('Security demonstration failed', e instanceof Error && 'code' in e ? e.code : 'unknown');
  process.exitCode = 1;
}
