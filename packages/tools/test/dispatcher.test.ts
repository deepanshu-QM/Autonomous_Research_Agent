import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ToolDispatcher, ToolRegistry, currentDateTime } from '../src/index.ts';

function setup(execute: typeof currentDateTime.execute) {
  const registry = new ToolRegistry();
  registry.register({ ...currentDateTime, execute });
  const controller = new AbortController();
  const dispatcher = new ToolDispatcher(registry, 50);
  const run = (grants = ['clock:read'], name = currentDateTime.name) =>
    dispatcher.execute({ name, arguments: {} }, { permissions: new Set(grants), signal: controller.signal });
  return { run, controller };
}
afterEach(() => { vi.useRealTimers(); });

it('denies missing grants, unknown names and pre-cancelled requests without running code', async () => {
  const execute = vi.fn(currentDateTime.execute);
  const { run, controller } = setup(execute);
  expect(await run([])).toMatchObject({ error: { code: 'PERMISSION_DENIED' } });
  expect(await run([], 'missing')).toMatchObject({ error: { code: 'UNKNOWN_TOOL' } });
  controller.abort();
  expect(await run()).toMatchObject({ error: { code: 'CANCELLED' } });
  expect(execute).not.toHaveBeenCalled();
});

it('rejects output that cannot be sent as JSON even when a custom schema accepts it', async () => {
  const registry = new ToolRegistry();
  registry.register({ ...currentDateTime, outputSchema: z.bigint(), execute: async () => 10n });
  const result = await new ToolDispatcher(registry).execute({ name: 'current_datetime', arguments: {} }, {
    permissions: new Set(['clock:read']), signal: new AbortController().signal,
  });
  expect(result).toMatchObject({ error: { code: 'INVALID_OUTPUT' } });
});

it('sanitizes thrown errors', async () => {
  const result = await setup(async () => { throw new Error('secret'); }).run();
  expect(result).toMatchObject({ success: false, error: { code: 'EXECUTION_FAILED' } });
  expect(JSON.stringify(result)).not.toContain('secret');
});

it.each(['TIMEOUT', 'CANCELLED'])('bounds waiting and signals the tool on %s', async code => {
  vi.useFakeTimers();
  let signal: AbortSignal | undefined;
  const { run, controller } = setup((_, ctx) => {
    signal = ctx.signal;
    return new Promise(() => {});
  });
  const pending = run();
  await vi.advanceTimersByTimeAsync(10);
  if (code === 'CANCELLED') controller.abort();
  await vi.advanceTimersByTimeAsync(40);
  expect(await pending).toMatchObject({ success: false, error: { code } });
  expect(signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
