import { afterEach, expect, it, vi } from 'vitest';
import { answer, call, calls, pending, second, setup } from './fixtures/scripted-provider.ts';

afterEach(() => { vi.useRealTimers(); });

it.each([
  { maxIterations: 0 }, { maxLLMCalls: Infinity }, { maxToolCalls: -1 }, { maxTokens: NaN },
  { maxDurationMs: 2_147_483_648 }, { maxConsecutiveFailures: 0.5 },
])('rejects invalid budgets %j', budget => {
  expect(() => setup([], { budget })).toThrow(RangeError);
});

it.each([
  [{ maxIterations: 1 }, 'max_iterations'],
  [{ maxLLMCalls: 1 }, 'max_llm_calls'],
] as const)('bounds inference with %j', async (budget, reason) => {
  const { agent, requests, events } = setup([calls(call), answer], { budget });
  expect(await agent.run('calculate')).toMatchObject({ run: { status: 'budget_exhausted' }, terminationReason: reason });
  expect(requests).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({ type: 'budget.exhausted', reason });
});

it('rejects oversized batches before doing any work', async () => {
  const { agent } = setup([calls(call, second)], { budget: { maxToolCalls: 1 } });
  expect(await agent.run('batch')).toMatchObject({ terminationReason: 'max_tool_calls',
    metrics: { tools: { executions: 0 } } });
});

it('permits a final answer after the last tool slot and removes definitions', async () => {
  const { agent, requests } = setup([calls(call), answer], { budget: { maxToolCalls: 1 } });
  expect((await agent.run('last')).answer).toBe('Done');
  expect(requests[1]?.tools).toEqual([]);
});

it('enforces a zero tool allowance even if the model invents a call', async () => {
  const { agent, requests } = setup([calls(call)], { budget: { maxToolCalls: 0 } });
  expect((await agent.run('none')).terminationReason).toBe('max_tool_calls');
  expect(requests[0]?.tools).toEqual([]);
});

const usage = { inputTokens: 8, outputTokens: 2, totalTokens: 10 };
it('accounts for overshoot and stops before dispatch even with partial reporting', async () => {
  const used = { ...calls(call), usage };
  const { agent } = setup([used, calls(call), used], { budget: { maxTokens: 15 } });
  expect(await agent.run('limit')).toMatchObject({ terminationReason: 'max_tokens',
    metrics: { llm: { totalTokens: 20, inputTokens: 16, outputTokens: 4, usageComplete: false },
      tools: { executions: 2 } } });
});

it('keeps an already generated answer when the last inference reaches the threshold', async () => {
  const { agent } = setup([{ ...answer, usage }], { budget: { maxTokens: 10 } });
  expect((await agent.run('answer')).terminationReason).toBe('final_response');
});

it('cancels before inference', async () => {
  const { agent, requests } = setup([answer]);
  expect((await agent.run('cancel', AbortSignal.abort())).run.status).toBe('cancelled');
  expect(requests).toHaveLength(0);
});

it.each(['user_cancelled', 'deadline_exceeded'])('interrupts inference on %s', async reason => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const { agent, requests } = setup([pending], { budget: { maxDurationMs: 100 } });
  const result = agent.run('wait', controller.signal);
  // Wait for asynchronous context assembly before cancelling an in-flight request.
  await vi.advanceTimersByTimeAsync(0);
  if (reason === 'user_cancelled') controller.abort();
  await vi.advanceTimersByTimeAsync(100);
  expect((await result).terminationReason).toBe(reason);
  expect(requests[0]?.signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it('distinguishes a shorter inference timeout from the run deadline', async () => {
  vi.useFakeTimers();
  const { agent } = setup([pending]);
  const run = agent.run('wait');
  await vi.advanceTimersByTimeAsync(10000);
  expect(await run).toMatchObject({ terminationReason: 'unrecoverable_error', inferenceError: 'TIMEOUT' });
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels between calls without starting the second dispatch', async () => {
  const controller = new AbortController();
  const { agent } = setup([calls(call, second)], { onEvent(event) {
    if (event.type === 'tool.completed') controller.abort();
  } });
  const result = await agent.run('stop', controller.signal);
  expect(result).toMatchObject({ terminationReason: 'user_cancelled', metrics: { tools: { executions: 1 } } });
});

it('cancels during a pending tool and releases its timer', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const { agent, registry } = setup([calls({ name: 'slow', arguments: {} })]);
  const { currentDateTime } = await import('@research/tools');
  registry.register({ ...currentDateTime, name: 'slow', permissions: ['calculator:execute'],
    execute: () => new Promise<never>(() => {}) });
  const pendingRun = agent.run('stop', controller.signal);
  await vi.advanceTimersByTimeAsync(10);
  controller.abort();
  const result = await pendingRun;
  expect(result.steps[0]?.observations[0]).toMatchObject({ error: { code: 'CANCELLED' } });
  expect(result.terminationReason).toBe('user_cancelled');
  expect(vi.getTimerCount()).toBe(0);
});
