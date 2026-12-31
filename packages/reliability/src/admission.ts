import { RateLimitConfig } from './schemas.ts';
import { ReliabilityError } from './faults.ts';
import type { Deadline } from './deadline.ts';
export class TokenBucket {
  private tokens: number;
  private last: number;
  constructor(
    private capacity: number,
    private rate: number,
    private now = Date.now,
  ) {
    if (!Number.isInteger(capacity) || capacity < 1 || !(rate > 0) || !Number.isFinite(rate))
      throw Error('Invalid bucket');
    this.tokens = capacity;
    this.last = now();
  }
  take() {
    const now = Math.max(this.last, this.now());
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) * this.rate) / 1000);
    this.last = now;
    if (this.tokens < 1) return Math.ceil(((1 - this.tokens) * 1000) / this.rate);
    this.tokens--;
    return 0;
  }
}
type Waiter = { start: () => void; reject: (e: unknown) => void };
export class Admission {
  private bucket: TokenBucket;
  private queue: Waiter[] = [];
  private wake?: ReturnType<typeof setTimeout>;
  private closed = false;
  active = 0;
  get depth() {
    return this.queue.length;
  }
  readonly config: RateLimitConfig;
  constructor(config: Partial<RateLimitConfig> = {}) {
    this.config = RateLimitConfig.parse(config);
    this.bucket = new TokenBucket(this.config.capacity, this.config.perSecond);
  }
  stop() {
    this.closed = true;
    clearTimeout(this.wake);
    for (const w of this.queue.splice(0)) w.reject(new ReliabilityError('shutdown'));
  }
  private drain() {
    clearTimeout(this.wake);
    while (!this.closed && this.queue.length && this.active < this.config.concurrency) {
      const wait = this.bucket.take();
      if (wait) {
        this.wake = setTimeout(() => this.drain(), Math.min(wait, 2147483647));
        return;
      }
      this.active++;
      this.queue.shift()!.start();
    }
  }
  async run<T>(deadline: Deadline, fn: () => Promise<T>, onWait?: (ms: number) => void) {
    deadline.check();
    if (this.closed) throw new ReliabilityError('shutdown');
    const start = Date.now();
    const { concurrency, waitMs, queue } = this.config;
    if (!this.queue.length && this.active < concurrency && !this.bucket.take()) this.active++;
    else {
      const code = this.active >= concurrency ? 'backpressure' : 'rate_limit';
      if (!waitMs || this.queue.length >= queue) throw new ReliabilityError(code);
      await new Promise<void>((resolve, reject) => {
        const remove = (reason: unknown) => {
          const i = this.queue.indexOf(w);
          if (i >= 0) {
            this.queue.splice(i, 1);
            w.reject(reason);
            this.drain();
          }
        };
        const abort = () => remove(deadline.signal.reason);
        const timer = setTimeout(() => remove(new ReliabilityError(code)), waitMs);
        const clean = () => {
          clearTimeout(timer);
          deadline.signal.removeEventListener('abort', abort);
        };
        const w: Waiter = {
          start: () => {
            clean();
            resolve();
          },
          reject: (e) => {
            clean();
            reject(e);
          },
        };
        deadline.signal.addEventListener('abort', abort, { once: true });
        this.queue.push(w);
        this.drain();
      });
    }
    try {
      deadline.check();
      if (this.closed) throw new ReliabilityError('shutdown');
      onWait?.(Date.now() - start);
      return await fn();
    } finally {
      this.active--;
      this.drain();
    }
  }
}
