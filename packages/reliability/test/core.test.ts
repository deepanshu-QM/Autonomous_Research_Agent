import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  RetryManager,
  classify,
  ReliabilityError,
  retryAfter,
  CircuitBreaker,
  Deadline,
  TokenBucket,
  Admission,
  health,
  Reliability,
  Telemetry,
  ReliabilityConfig,
  FallbackManager,
  type Clock,
} from '../src/index.ts';
import { FaultInjectionEngine } from '../../../apps/playground/src/fixtures/faults.ts';
const failure = (status: number) => Object.assign(Error('sensitive detail'), { status });
const ctx = { safety: 'safe' as const, deadline: 10000 };
function fake() {
  let now = 0;
  const sleeps: number[] = [];
  const time: Clock = {
    now: () => now,
    random: () => 0.5,
    sleep: async (ms) => {
      now += ms;
      sleeps.push(ms);
    },
  };
  return { time, sleeps };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
describe('classification and retry eligibility', () => {
  it.each([
    [401, 'authentication'],
    [403, 'authorization'],
    [400, 'invalid_request'],
    [429, 'rate_limit'],
    [500, 'server'],
    [503, 'server'],
  ] as const)('classifies HTTP %i', (status, expected) => {
    expect(classify(failure(status)).category).toBe(expected);
  });
  it.each([
    ['ECONNRESET', 'network'],
    ['40001', 'conflict'],
    ['40P01', 'conflict'],
    ['08006', 'database'],
    ['SCHEMA_VALIDATION_ERROR', 'invalid_response'],
    ['CONTEXT_OVERFLOW', 'context'],
    ['INVALID_ARGUMENTS', 'arguments'],
    ['ENOMEM', 'resource'],
    ['max_tokens', 'budget'],
    ['AMBIGUOUS', 'ambiguous'],
  ] as const)('classifies wrapped %s', (code, expected) => {
    expect(classify(new Error('wrapper', { cause: { code } })).category).toBe(expected);
  });
  it('preserves cause without serializing the message into classifications', () => {
    const e = failure(500);
    const wrapped = new ReliabilityError('server', e);
    expect(wrapped.cause).toBe(e);
    expect(JSON.stringify(classify(wrapped))).not.toContain('sensitive');
  });
  it('supports delta and HTTP date Retry-After', () => {
    expect(retryAfter('3')).toBe(3000);
    expect(retryAfter(new Date(4000).toUTCString(), 1000)).toBe(3000);
    expect(retryAfter('bad')).toBeUndefined();
  });
  it('uses capped exponential full jitter and preserves the final cause', async () => {
    const { time, sleeps } = fake();
    const manager = new RetryManager({ baseMs: 100, capMs: 300, attempts: 4 }, time);
    const error = failure(503);
    const fn = vi.fn().mockRejectedValue(error);
    await expect(manager.run(ctx, fn)).rejects.toBe(error);
    expect(sleeps).toEqual([50, 100, 150]);
    expect(fn).toHaveBeenCalledTimes(4);
  });
  it('respects Retry-After without violating deadline or delay cap', async () => {
    const { time, sleeps } = fake();
    const manager = new RetryManager({ mode: 'fixed', baseMs: 10, jitter: false }, time);
    const fn = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(failure(429), { retryAfterMs: 700 }))
      .mockResolvedValue('ok');
    expect(await manager.run(ctx, fn)).toBe('ok');
    expect(sleeps).toEqual([700]);
    await expect(
      manager.run({ ...ctx, deadline: 705 }, async () => {
        throw failure(500);
      }),
    ).rejects.toThrow();
    expect(sleeps).toHaveLength(1);
  });
  it.each([
    failure(401),
    failure(403),
    Error('unknown'),
    new ReliabilityError('ambiguous'),
    new ReliabilityError('budget'),
    new ReliabilityError('cancelled'),
  ])('never replays permanent or uncertain failures', async (error) => {
    const fn = vi.fn().mockRejectedValue(error);
    await expect(new RetryManager({}, fake().time).run(ctx, fn)).rejects.toBe(error);
    expect(fn).toHaveBeenCalledOnce();
  });
  it('bounds nested retries, refuses unsafe operations and requires external keys', async () => {
    const manager = new RetryManager({}, fake().time);
    const fn = vi.fn().mockRejectedValue(failure(500));
    await expect(manager.run(ctx, () => manager.run(ctx, fn))).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(3);
    for (const safety of ['unsafe', 'external'] as const) {
      fn.mockClear();
      await expect(manager.run({ ...ctx, safety }, fn)).rejects.toThrow();
      expect(fn).toHaveBeenCalledOnce();
    }
    fn.mockClear();
    await expect(manager.run({ ...ctx, safety: 'external', key: 'existing' }, fn)).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(3);
  });
  it('cancels during backoff', async () => {
    const controller = new AbortController();
    const fn = vi.fn().mockRejectedValue(failure(500));
    const manager = new RetryManager({ baseMs: 100, jitter: false });
    const pending = manager.run({ ...ctx, deadline: Date.now() + 10000, signal: controller.signal }, fn, () =>
      controller.abort(),
    );
    await expect(pending).rejects.toThrow();
    expect(fn).toHaveBeenCalledOnce();
  });
});
describe('breaker and load shedding', () => {
  it('isolates outage windows and permits one recovery probe', async () => {
    let now = 0;
    const states: string[] = [];
    const breaker = new CircuitBreaker(
      { windowMs: 10, cooldownMs: 20, threshold: 2 },
      () => now,
      (s) => states.push(s),
    );
    async function fail(status: number) {
      await expect(
        breaker.run(async () => {
          throw failure(status);
        }),
      ).rejects.toThrow();
    }
    await fail(503);
    now = 20;
    await fail(500);
    await fail(401);
    expect(breaker.state).toBe('closed');
    await fail(503);
    expect(breaker.state).toBe('open');
    now = 41;
    let resolve!: () => void;
    const pending = breaker.run(
      () =>
        new Promise<void>((r) => {
          resolve = r;
        }),
    );
    await expect(breaker.run(async () => true)).rejects.toMatchObject({ category: 'open' });
    resolve();
    await pending;
    expect(states).toEqual(['open', 'half-open', 'closed']);
  });
  it('ignores stale completions and reopens after failed probe', async () => {
    let now = 0;
    const b = new CircuitBreaker({ threshold: 1, cooldownMs: 1 }, () => now);
    let release!: () => void;
    const job = b.run(
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    await expect(
      b.run(async () => {
        throw failure(503);
      }),
    ).rejects.toThrow();
    release();
    await job;
    expect(b.state).toBe('open');
    now++;
    await expect(
      b.run(async () => {
        throw failure(500);
      }),
    ).rejects.toThrow();
    expect(b.state).toBe('open');
  });
  it('refills fractional tokens without exceeding capacity', () => {
    let now = 0;
    const b = new TokenBucket(2, 2, () => now);
    expect([b.take(), b.take(), b.take()]).toEqual([0, 0, 500]);
    now = 250;
    expect(b.take()).toBe(250);
    now = 500;
    expect(b.take()).toBe(0);
    now = 10000;
    expect([b.take(), b.take(), b.take()]).toEqual([0, 0, 500]);
  });
  it('enforces concurrency, bounded waiting and cancellation', async () => {
    const gate = new Admission({ queue: 1 });
    const d = new Deadline(2000);
    const stop = new AbortController();
    const child = new Deadline(2000, stop.signal, d);
    let release!: () => void;
    const job = gate.run(
      d,
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    const waiting = gate.run(child, async () => true);
    expect(gate.depth).toBe(1);
    await expect(gate.run(d, async () => true)).rejects.toMatchObject({ category: 'backpressure' });
    stop.abort();
    await expect(waiting).rejects.toThrow();
    expect(gate.depth).toBe(0);
    release();
    await job;
    expect(gate.active).toBe(0);
    child.close();
    d.close();
  });
  it('times out queued requests without starting them', async () => {
    vi.useFakeTimers();
    const gate = new Admission({ capacity: 1, perSecond: 1, waitMs: 20 });
    const d = new Deadline(1000);
    await gate.run(d, async () => 1);
    const fn = vi.fn();
    const check = expect(gate.run(d, fn)).rejects.toMatchObject({ category: 'rate_limit' });
    await vi.advanceTimersByTimeAsync(21);
    await check;
    expect(fn).not.toHaveBeenCalled();
    d.close();
  });
  it('bounds child deadlines and suppresses late results', async () => {
    vi.useFakeTimers();
    const parent = new Deadline(50),
      child = new Deadline(500, undefined, parent);
    expect(child.expires).toBe(parent.expires);
    const publish = vi.fn();
    const pending = child.wait(() => new Promise((r) => setTimeout(() => r(5), 75))).then(publish);
    const checked = expect(pending).rejects.toMatchObject({ category: 'timeout' });
    await vi.advanceTimersByTimeAsync(100);
    await checked;
    expect(publish).not.toHaveBeenCalled();
    child.close();
    parent.close();
  });
});
describe('isolation and diagnostics', () => {
  it('checks explicit local fallback grants and capability matching', () => {
    const f = new FallbackManager('alternate', {
      approved: true,
      local: true,
      tools: false,
      structured: true,
      window: 4096,
    });
    const need = { tools: false, structured: true, window: 4000 };
    expect(f.select(failure(503), need)).toBe('alternate');
    expect(() => f.select(failure(403), need)).toThrow();
    expect(() => f.select(failure(500), { ...need, tools: true })).toThrow();
    expect(() => f.select(failure(500), { ...need, window: 8192 })).toThrow();
    expect(() =>
      new FallbackManager('x', { approved: false, local: true, ...need }).select(failure(503), need),
    ).toThrow();
  });
  it('links spans across await and excludes untrusted fields and raw errors', async () => {
    const lines: string[] = [];
    const config = ReliabilityConfig.parse({ tracing: 'memory', logging: 'info' });
    const telemetry = new Telemetry(config, {
      write: (line) => {
        lines.push(line);
      },
    });
    const rt = new Reliability(config, telemetry);
    await rt.run(async () => {
      await Promise.resolve();
      await rt
        .observe(
          'planning',
          async () => {
            throw Error('password=DO_NOT_LOG');
          },
          { taskId: 'DO_NOT_LOG' },
        )
        .catch(() => {});
    });
    const [child, parent] = telemetry.memory.getFinishedSpans();
    expect(child?.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
    expect(lines.join('')).toContain('traceId');
    expect(lines.join('')).not.toContain('DO_NOT_LOG');
    expect(JSON.stringify(child?.attributes)).not.toContain('DO_NOT_LOG');
    await rt.shutdown();
  });
  it('ignores failed log sinks', async () => {
    const config = ReliabilityConfig.parse({ logging: 'info' });
    const telemetry = new Telemetry(config, {
      write() {
        throw Error('broken');
      },
    });
    const rt = new Reliability(config, telemetry);
    expect(await rt.run(async () => 42)).toBe(42);
    expect(telemetry.failures).toBeGreaterThan(0);
    await rt.shutdown();
  });
  it('distinguishes readiness and optional health from liveness', async () => {
    const rt = new Reliability();
    const probe = {
      name: 'mock',
      domain: 'database' as const,
      required: false,
      async check() {
        throw failure(500);
      },
    };
    expect((await health(rt, [probe])).ready).toBe(true);
    expect(await health(rt, [{ ...probe, required: true }])).toMatchObject({ ready: false, live: true });
    await rt.shutdown();
  });
  it('drains a safe job and refuses new objectives', async () => {
    const rt = new Reliability();
    const cleanup = vi.fn(async () => {});
    let release!: () => void;
    const work = rt.run(
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    const drain = rt.shutdown(cleanup);
    await expect(rt.run(async () => true)).rejects.toMatchObject({ category: 'shutdown' });
    release();
    await work;
    await drain;
    await rt.shutdown(cleanup);
    expect(cleanup).toHaveBeenCalledOnce();
  });
  it('blocks injection in production and isolates counters per fixture', async () => {
    const opts = { enabled: true, scenario: '503', times: 1 } as const;
    const f = new FaultInjectionEngine(opts, 'test');
    await expect(f.hit()).rejects.toMatchObject({ status: 503 });
    await expect(f.hit()).resolves.toBeUndefined();
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => new FaultInjectionEngine(opts, 'test')).toThrow();
  });
});

it('separates embedding and inference outages', async () => {
  const rt = new Reliability({circuit:{threshold:1}});
  await expect(rt.operation('embedding',undefined,async()=>{throw failure(500);})).rejects.toThrow();
  await expect(rt.operation('embedding',undefined,async()=>1)).rejects.toMatchObject({category:'open'});
  expect(await rt.operation('inference',undefined,async()=>2)).toBe(2);
  expect(rt.snapshot().embedding?.circuitRejections).toBe(1);
  await rt.shutdown();
});
it('kills the wait for stalled work at shutdown without accepting a late result', async () => {
  vi.useFakeTimers();
  const rt = new Reliability({timeouts:{shutdown:100}});
  const job = rt.run(()=>new Promise<void>(()=>{}));
  const result = expect(job).rejects.toMatchObject({category:'shutdown'});
  const stop=rt.shutdown();
  await vi.advanceTimersByTimeAsync(110);
  await result;
  await stop;
});
