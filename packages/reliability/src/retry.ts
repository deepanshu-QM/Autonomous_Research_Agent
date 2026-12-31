import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as wait } from 'node:timers/promises';
import { RetryPolicy, RetryContext, type FaultCategory } from './schemas.ts';
import { classify, ReliabilityError } from './faults.ts';
export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  random(): number;
}
export const clock: Clock = {
  now: () => Date.now(),
  random: Math.random,
  sleep: (ms, signal) => wait(ms, undefined, signal ? { signal } : {}),
};
const owner = new AsyncLocalStorage<boolean>();
export type RetryNotice = (attempt: number, delay: number, category: FaultCategory) => void;
export class RetryManager {
  readonly policy: RetryPolicy;
  constructor(
    policy: Partial<RetryPolicy> = {},
    private time: Clock = clock,
  ) {
    this.policy = RetryPolicy.parse(policy);
  }
  async run<T>(
    input: RetryContext,
    operation: (attempt: number) => Promise<T>,
    notice?: RetryNotice,
    eligible?: (error: unknown) => boolean,
  ) {
    const ctx = RetryContext.parse(input);
    const policy = this.policy;
    const safe = ctx.safety === 'safe' || (ctx.safety === 'external' && !!ctx.key);
    const limit = owner.getStore() || !safe ? 1 : policy.attempts;
    return owner.run(true, async () => {
      for (let attempt = 1; ; attempt++) {
        ctx.signal?.throwIfAborted();
        if (this.time.now() >= ctx.deadline) throw new ReliabilityError('timeout');
        try {
          const result = await operation(attempt);
          ctx.signal?.throwIfAborted();
          if (this.time.now() >= ctx.deadline) throw new ReliabilityError('timeout');
          return result;
        } catch (error) {
          ctx.signal?.throwIfAborted();
          const f = classify(error);
          if ((eligible && !eligible(error)) || attempt >= limit || !f.recoverable || f.ambiguous)
            throw error;
          const ceiling = Math.min(
            policy.capMs,
            policy.baseMs * (policy.mode === 'fixed' ? 1 : 2 ** (attempt - 1)),
          );
          const delay = Math.max(
            f.retryAfterMs ?? 0,
            policy.jitter ? Math.floor(this.time.random() * (ceiling + 1)) : ceiling,
          );
          if (delay > policy.capMs || this.time.now() + delay >= ctx.deadline) throw error;
          notice?.(attempt, delay, f.category);
          await this.time.sleep(delay, ctx.signal);
        }
      }
    });
  }
}
