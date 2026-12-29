import { expect, it } from 'vitest';
import { answer, call, calls, invalid, setup } from './fixtures/scripted-provider.ts';

it.each([
  [invalid, 'INVALID_ARGUMENTS'],
  [{ name: 'unknown', arguments: {} }, 'UNKNOWN_TOOL'],
  [{ name: 'current_datetime', arguments: { permissions: ['clock:read'] } }, 'PERMISSION_DENIED'],
] as const)('reports %s to the model and accepts a correction', async (bad, code) => {
  const { agent, requests, events } = setup([calls(bad), calls(call), answer]);
  const result = await agent.run('correct');
  expect(requests[1]?.messages.at(-1)?.content).toContain(code);
  expect(result.metrics.tools).toMatchObject({ successes: 1, failures: 1 });
  expect(events.some(e => e.type === 'tool.failed')).toBe(true);
  expect(result.run.status).toBe('completed');
});

it('detects identical failed calls with reordered keys and changed IDs', async () => {
  const again = { ...invalid, id: 'other', arguments: { b: 0, a: 10, operation: 'divide' } };
  const { agent } = setup([calls(invalid), calls(again), answer]);
  const result = await agent.run('repeat');
  expect(result).toMatchObject({ terminationReason: 'repeated_tool_call', metrics: { tools: { failures: 2 } } });
});

it('resets the streak after success and bounds different failures', async () => {
  const missing = { name: 'missing', arguments: {} };
  const { agent } = setup([calls(invalid, call, invalid, missing), answer], { budget: { maxConsecutiveFailures: 2 } });
  expect(await agent.run('recover')).toMatchObject({ terminationReason: 'repeated_failure',
    metrics: { tools: { executions: 4, successes: 1 } } });
});

it('records failed inference without exposing provider errors', async () => {
  const { agent, events } = setup([async () => { throw new Error('secret'); }]);
  const result = await agent.run('offline');
  expect(result.run.status).toBe('failed');
  expect(result.metrics.llm.inferenceCalls).toBe(1);
  expect(events.at(-1)?.type).toBe('run.failed');
  expect(JSON.stringify(result)).not.toContain('secret');
});
