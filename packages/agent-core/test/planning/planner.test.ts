import { afterEach, expect, it, vi } from 'vitest';
import { PlanningResultSchema } from '../../src/index.ts';
import { setup, pending, reply, task, valid, usage } from './fixtures.ts';

const request = { objective: 'Plan arithmetic' };
afterEach(() => { vi.useRealTimers(); });

it('uses authorized descriptions and leaves tool execution outside planning', async () => {
  const { planner, generateWithSchema, permissions, gateway } = setup();
  permissions.add('clock:read');
  const generate = vi.spyOn(gateway, 'generateStructured');
  const result = await planner.plan(request);
  expect(PlanningResultSchema.parse(result)).toMatchObject({
    success: true, objective: request.objective, executionOrder: ['T1'],
    metrics: { attempts: 1, inferenceCalls: 1, validationFailures: 0, generatedTasks: 1, ...usage },
  });
  const prompt = generateWithSchema.mock.calls[0]?.[0].messages[0]?.content;
  expect(prompt).toContain('calculator');
  expect(prompt).not.toContain('current_datetime');
  expect(generate.mock.calls[0]?.[2]).toEqual({ maxRetries: 0, thinking: false });
});

it('counts malformed JSON and semantic errors against the same attempt budget', async () => {
  const { planner, generateWithSchema } = setup();
  generateWithSchema.mockResolvedValueOnce({ model: 'mock', content: 'bad', usage })
    .mockResolvedValueOnce(reply({ tasks: [task('T1', ['T8'])] }));
  const result = await planner.plan(request);
  expect(result).toMatchObject({ success: true, metrics: { attempts: 3, validationFailures: 2,
    inferenceCalls: 3, inputTokens: 36, outputTokens: 24, totalTokens: 60, usageComplete: true } });
  expect(generateWithSchema.mock.calls[2]?.[0].messages[0]?.content).toContain('MISSING_DEPENDENCY');
});

it('rejects injected state and marks missing usage incomplete', async () => {
  const { planner, generateWithSchema } = setup();
  generateWithSchema.mockResolvedValueOnce({ model: 'mock', content: '{"tasks":[],"maxAttempts":99}' });
  expect(await planner.plan(request)).toMatchObject({ success: true,
    metrics: { attempts: 2, usageComplete: false, totalTokens: 20, validationFailures: 1 } });
});

it('retains the last semantic failure without multiplying retries', async () => {
  const { planner, generateWithSchema } = setup({ maxAttempts: 2 });
  generateWithSchema.mockResolvedValue(reply({ tasks: [task('T1', [], ['current_datetime'])] }));
  const result = await planner.plan(request);
  expect(PlanningResultSchema.parse(result)).toMatchObject({ success: false, error: { code: 'UNAVAILABLE_CAPABILITY' },
    metrics: { attempts: 2, inferenceCalls: 2, generatedTasks: 0, validationFailures: 2 } });
  expect(generateWithSchema).toHaveBeenCalledTimes(2);
});

it('never retries connection failures', async () => {
  const { planner, generateWithSchema } = setup();
  generateWithSchema.mockRejectedValue(new Error('sensitive error'));
  const result = await planner.plan(request);
  expect(result).toMatchObject({ success: false, error: { code: 'PROVIDER_ERROR' } });
  expect(JSON.stringify(result)).not.toContain('sensitive');
  expect(generateWithSchema).toHaveBeenCalledTimes(1);
});

it('rejects invalid trusted limits or blank objectives before calling inference', async () => {
  expect(() => setup({ maxAttempts: 0 })).toThrow();
  expect(() => setup({ maxTasks: Infinity })).toThrow();
  expect(() => setup({ maxDurationMs: -1 })).toThrow();
  const { planner, generateWithSchema } = setup();
  await expect(planner.plan({ objective: ' ' })).rejects.toThrow();
  expect(generateWithSchema).not.toHaveBeenCalled();
});

it('does not start a pre-cancelled request', async () => {
  const { planner, generateWithSchema } = setup();
  const result = await planner.plan({ ...request, signal: AbortSignal.abort() });
  expect(result).toMatchObject({ error: { code: 'CANCELLED' }, metrics: { inferenceCalls: 0 } });
  expect(generateWithSchema).not.toHaveBeenCalled();
});

it.each(['CANCELLED', 'TIMEOUT'])('stops during inference on %s and releases timers', async code => {
  vi.useFakeTimers();
  const { planner, generateWithSchema } = setup({ maxDurationMs: 100 });
  const controller = new AbortController();
  generateWithSchema.mockImplementation(pending);
  const result = planner.plan({ ...request, signal: controller.signal });
  // Wait for asynchronous context assembly before cancelling an in-flight request.
  await vi.advanceTimersByTimeAsync(0);
  if (code === 'CANCELLED') controller.abort();
  await vi.advanceTimersByTimeAsync(100);
  expect(await result).toMatchObject({ success: false, error: { code }, metrics: { inferenceCalls: 1 } });
  expect(generateWithSchema.mock.calls[0]?.[0].signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it('shares the planning deadline across attempts', async () => {
  vi.useFakeTimers();
  const { planner, generateWithSchema } = setup({ maxDurationMs: 100 });
  generateWithSchema.mockImplementationOnce(async () => {
    await new Promise(resolve => setTimeout(resolve, 80));
    return reply({ tasks: [] });
  }).mockImplementationOnce(pending);
  const result = planner.plan(request);
  await vi.advanceTimersByTimeAsync(100);
  expect(await result).toMatchObject({ error: { code: 'TIMEOUT' },
    metrics: { attempts: 2, validationFailures: 1, totalTokens: 20, usageComplete: false } });
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps metrics and plans isolated between requests', async () => {
  const { planner } = setup();
  const first = await planner.plan(request);
  if (first.success) first.plan.tasks.length = 0;
  expect(await planner.plan(request)).toMatchObject({ plan: valid, metrics: { attempts: 1 } });
});
