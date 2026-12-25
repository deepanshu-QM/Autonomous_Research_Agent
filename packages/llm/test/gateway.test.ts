import { afterEach, expect, it, vi } from 'vitest';
import { LLMGateway, type LLMRequest, type LLMResponse } from '../src/index.ts';

const messages = [{ role: 'user', content: 'Hello' }] as const;
const result = { model: 'fake', content: 'Hi' };
afterEach(() => { vi.useRealTimers(); });

it('delegates and releases the deadline timer', async () => {
  vi.useFakeTimers();
  const generate = vi.fn(async () => result);
  await expect(new LLMGateway({ generate }, 100).generate({ messages })).resolves.toBe(result);
  expect(generate).toHaveBeenCalledWith({ messages, signal: expect.any(AbortSignal) });
  expect(vi.getTimerCount()).toBe(0);
});

it('rejects empty and pre-cancelled requests before delegation', async () => {
  const generate = vi.fn(async () => result);
  const gateway = new LLMGateway({ generate }, 100);
  await expect(gateway.generate({ messages: [] })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  await expect(gateway.generate({ messages, signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'CANCELLED' });
  expect(generate).not.toHaveBeenCalled();
});

function waitForAbort({ signal }: LLMRequest) {
  return new Promise<LLMResponse>((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

it.each(['TIMEOUT', 'CANCELLED'])('aborts the provider on %s', async code => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const gateway = new LLMGateway({ generate: waitForAbort }, 100);
  const pending = gateway.generate({ messages, signal: controller.signal });
  if (code === 'CANCELLED') controller.abort();
  vi.advanceTimersByTime(100);
  await expect(pending).rejects.toMatchObject({ code });
  expect(vi.getTimerCount()).toBe(0);
});

it('preserves provider failures and clears the timer', async () => {
  vi.useFakeTimers();
  const error = new Error('provider failed');
  const gateway = new LLMGateway({ generate: async () => { throw error; } }, 100);
  await expect(gateway.generate({ messages })).rejects.toBe(error);
  expect(vi.getTimerCount()).toBe(0);
});
