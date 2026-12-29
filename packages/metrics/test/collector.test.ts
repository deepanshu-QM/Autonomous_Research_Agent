import { expect, it } from 'vitest';
import { MetricsCollector } from '../src/index.ts';

it('sums reported usage and counts failed requests without fabricating usage', async () => {
  const metrics = new MetricsCollector();
  const usage = { inputTokens: 2, outputTokens: 1, totalTokens: 3 };
  await metrics.measureInference(async () => ({ usage }));
  await metrics.measureInference(async () => ({ usage }));
  expect(metrics.snapshot().llm).toMatchObject({ usageComplete: true, totalTokens: 6 });
  await expect(metrics.measureInference(async () => { throw new Error('failed'); })).rejects.toThrow();
  expect(metrics.snapshot().llm).toMatchObject({
    inferenceCalls: 3, inputTokens: 4, outputTokens: 2, totalTokens: 6, usageComplete: false,
  });
  metrics.recordTool({ success: true, durationMs: 2 });
  metrics.recordTool({ success: false, durationMs: 3 });
  expect(metrics.snapshot().tools).toEqual({ executions: 2, successes: 1, failures: 1, latencyMs: 5 });
});

it('keeps individual tool timings detached from snapshots', () => {
  const metrics = new MetricsCollector();
  metrics.recordTool({ tool: 'calculator', success: true, durationMs: 3 });
  metrics.recordTool({ tool: 'clock', success: false, durationMs: 4 });
  metrics.snapshot().toolRecords.pop();
  expect(metrics.snapshot().toolRecords).toEqual([
    { tool: 'calculator', success: true, durationMs: 3 },
    { tool: 'clock', success: false, durationMs: 4 },
  ]);
});

it('omits unknown totals and keeps runs independent', async () => {
  const metrics = new MetricsCollector();
  await metrics.measureInference(async () => ({}));
  expect(metrics.snapshot().llm).not.toHaveProperty('totalTokens');
  expect(new MetricsCollector().snapshot().llm.inferenceCalls).toBe(0);
});
