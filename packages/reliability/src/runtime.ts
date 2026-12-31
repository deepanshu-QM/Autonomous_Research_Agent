import { AsyncLocalStorage } from 'node:async_hooks';
import { ReliabilityCollector } from '@research/metrics';
import type { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { Admission } from './admission.ts';
import { CircuitBreaker } from './circuit.ts';
import { Deadline } from './deadline.ts';
import { classify, ReliabilityError } from './faults.ts';
import { RetryManager } from './retry.ts';
import {
  Domain,
  Operation,
  ReliabilityConfig,
  type FaultCategory,
  type ReliabilityEvent,
} from './schemas.ts';
import { Telemetry, type Correlation } from './telemetry.ts';

const fallbackScope = new AsyncLocalStorage<boolean>();
export type SharedAdmission=<T>(signal:AbortSignal,work:(s:AbortSignal)=>Promise<T>)=>Promise<T>;
const inferenceScope = new AsyncLocalStorage<AbortSignal>();
// Acquire capacity before reserving objective budget. The gateway reuses that admission.
export function admitInference<T>(signal: AbortSignal | undefined, fn: () => Promise<T>) {
  const runtime = activeReliability();
  if (!runtime) return fn();
  const admitted=(s:AbortSignal)=>inferenceScope.run(s,fn);
  return runtime.operation(fallbackScope.getStore() ? 'fallback' : 'inference', signal, (child) =>
    runtime.sharedInference?runtime.sharedInference(child,admitted):admitted(child),
  );
}
export const alternateProvider = <T>(fn: () => Promise<T>) => fallbackScope.run(true, fn);
export const detached = <T>(fn: () => Promise<T>) => local.exit(fn);
const local = new AsyncLocalStorage<{ runtime: Reliability; deadline?: Deadline }>();
export const checkCurrentDeadline = () => local.getStore()?.deadline?.check();
export const activeReliability = () => local.getStore()?.runtime;
export function observe<T>(name: Operation, fn: () => Promise<T>, ids: Correlation = {}) {
  return activeReliability()?.observe(name, fn, ids) ?? fn();
}
export function guarded<T>(
  name: Domain,
  signal: AbortSignal | undefined,
  fn: (s: AbortSignal) => Promise<T>,
  ids: Correlation = {},
) {
  const admission = inferenceScope.getStore();
  if (name === 'inference' && admission) {
    const combined = signal ? AbortSignal.any([signal, admission]) : admission;
    combined.throwIfAborted();
    return fn(combined);
  }
  if (name === 'inference' && fallbackScope.getStore()) name = 'fallback';
  return activeReliability()?.operation(name, signal, fn, ids) ?? fn(signal ?? new AbortController().signal);
}
export class Reliability {
  sharedInference?:SharedAdmission;
  readonly config: ReliabilityConfig;
  readonly telemetry: Telemetry;
  readonly retry: RetryManager;
  private counters = new Map<Operation, ReliabilityCollector>();
  private gates = new Map<Domain, Admission>();
  private circuits = new Map<Domain, CircuitBreaker>();
  private pending = new Set<Promise<unknown>>();
  private stop = new AbortController();
  private closing?: Promise<void>;
  get accepting() {
    return !this.closing && !this.stop.signal.aborted;
  }
  constructor(input: z.input<typeof ReliabilityConfig> = {}, telemetry?: Telemetry) {
    this.config = ReliabilityConfig.parse(input);
    this.telemetry = telemetry ?? new Telemetry(this.config);
    this.retry = new RetryManager(this.config.retry);
    for (const op of Operation.options) this.counters.set(op, new ReliabilityCollector());
    for (const domain of Domain.options) {
      const limits =
        this.config.limits[domain] ??
        (domain === 'database' ? { capacity: 100, perSecond: 100, concurrency: 4 } : {});
      this.gates.set(domain, new Admission(limits));
      this.circuits.set(
        domain,
        new CircuitBreaker(this.config.circuit, Date.now, (state) => {
          this.metrics(domain).transitions++;
          this.event(domain, 'transition', undefined, state);
        }),
      );
    }
  }
  metrics(op: Operation) {
    return this.counters.get(op)!;
  }
  snapshot() {
    return Object.fromEntries(
      [...this.counters].map(([name, m]) => {
        const gate = this.gates.get(name as Domain);
        return [name, m.snapshot(gate?.depth, gate?.active)];
      }),
    );
  }
  event(
    operation: Operation,
    outcome: ReliabilityEvent['outcome'],
    category?: FaultCategory,
    state?: ReliabilityEvent['state'],
  ) {
    if (outcome === 'degraded') this.metrics(operation).degraded++;
    this.telemetry.event(
      { operation, outcome, at: Date.now(), durationMs: 0, category, state },
      outcome === 'success' ? 'info' : 'warn',
    );
  }
  async observe<T>(name: Operation, fn: () => Promise<T>, ids: Correlation = {}) {
    return this.telemetry.span(
      name,
      async () => {
        const start = performance.now();
        let category: FaultCategory | undefined;
        try {
          const result = await fn();
          if (result && typeof result === 'object') {
            if ('success' in result && result.success === false)
              category = classify('error' in result ? result.error : undefined).category;
            if (
              'status' in result &&
              ['failed', 'partial', 'cancelled', 'budget_exhausted'].includes(String(result.status))
            )
              category =
                result.status === 'cancelled'
                  ? 'cancelled'
                  : result.status === 'budget_exhausted'
                    ? 'budget'
                    : 'unknown';
          }
          return result;
        } catch (error) {
          category = classify(error, name).category;
          throw error;
        } finally {
          const durationMs = performance.now() - start;
          this.metrics(name).record(durationMs, category);
          this.telemetry.event(
            {
              operation: name,
              at: Date.now(),
              durationMs,
              outcome: category ? 'failure' : 'success',
              category,
            },
            category ? 'error' : 'info',
          );
        }
      },
      ids,
    );
  }
  async operation<T>(
    name: Domain,
    signal: AbortSignal | undefined,
    fn: (s: AbortSignal) => Promise<T>,
    ids: Correlation = {},
  ) {
    const deadline = new Deadline(
      this.config.timeouts[name === 'fallback' ? 'inference' : name],
      signal,
      local.getStore()?.deadline,
    );
    const stats = this.metrics(name);
    try {
      return await this.observe(
        name,
        () =>
          deadline.wait(() =>
            this.gates.get(name)!.run(
              deadline,
              () =>
                this.circuits.get(name)!.run(async () => {
                  try {
                    const result = await local.run({ runtime: this, deadline }, () => fn(deadline.signal));
                    deadline.check();
                    return result;
                  } catch (error) {
                    if (deadline.signal.aborted) throw deadline.signal.reason;
                    throw error;
                  }
                }),
              (ms) => {
                stats.queueWaitMs += ms;
              },
            ),
          ),
        ids,
      );
    } finally {
      deadline.close();
    }
  }
  async retrySafe<T>(
    name: Domain,
    signal: AbortSignal | undefined,
    fn: () => Promise<T>,
    deadline: number,
    eligible?: (error: unknown) => boolean,
  ) {
    const stats = this.metrics(name);
    const parent = local.getStore()?.deadline?.signal;
    if (parent) signal = signal ? AbortSignal.any([signal, parent]) : parent;
    let retried = false;
    const result = await this.retry.run(
      {
        safety: 'safe',
        deadline: Math.min(deadline, local.getStore()?.deadline?.expires ?? Infinity),
        signal,
      },
      (attempt) => {
        if (attempt === 1) return fn();
        if (!this.accepting) throw new ReliabilityError('shutdown');
        return this.observe('retry', fn);
      },
      (_, delay, fault) => {
        if (!retried) stats.retried++;
        retried = true;
        stats.retries++;
        this.event(name, 'retry', fault);
      },
      eligible,
    );
    if (retried) stats.recovered++;
    return result;
  }
  async timed<T>(
    name: 'memory' | 'planning' | 'evaluation',
    signal: AbortSignal | undefined,
    fn: (s: AbortSignal) => Promise<T>,
  ) {
    const d = new Deadline(this.config.timeouts[name], signal, local.getStore()?.deadline);
    try {
      return await this.observe(name, () =>
        local.run({ runtime: this, deadline: d }, () => d.wait(() => fn(d.signal))),
      );
    } finally {
      d.close();
    }
  }
  run<T>(fn: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal, id = randomUUID() as string) {
    if (!this.accepting) return Promise.reject<T>(new ReliabilityError('shutdown'));
    if (signal?.aborted) return Promise.reject<T>(signal.reason);
    const parent = signal ? AbortSignal.any([signal, this.stop.signal]) : this.stop.signal;
    const deadline = new Deadline(this.config.timeouts.objective, parent, local.getStore()?.deadline);
    // Track actual work until it releases ownership, even if the caller has already timed out.
    const job = local.run({ runtime: this, deadline }, () =>
      this.observe(
        'objective',
        async () => {
          deadline.check();
          const value = await fn(deadline.signal);
          deadline.check();
          return value;
        },
        { objectiveId: id },
      ),
    );
    this.pending.add(job);
    const done = () => {
      this.pending.delete(job);
      deadline.close();
    };
    job.then(done, done);
    return deadline.wait(() => job);
  }
  shutdown(cleanup: () => Promise<void> = async () => {}) {
    return (this.closing ??= this.drain(cleanup));
  }
  private async drain(cleanup: () => Promise<void>) {
    const ms = this.config.timeouts.shutdown;
    const bounded = async (fn: () => Promise<unknown>, fraction: number) => {
      const d = new Deadline(Math.max(1, Math.floor(ms * fraction)));
      try {
        await d.wait(fn);
      } catch (error) {
        this.event('shutdown', 'failure', classify(error).category);
      } finally {
        d.close();
      }
    };
    this.event('shutdown', 'transition');
    for (const [k, g] of this.gates) if (k !== 'database') g.stop();
    await bounded(() => Promise.allSettled([...this.pending]), 0.45);
    this.stop.abort(new ReliabilityError('shutdown'));
    await bounded(() => Promise.allSettled([...this.pending]), 0.25);
    this.gates.get('database')!.stop();
    await bounded(cleanup, 0.15);
    await bounded(() => this.telemetry.close(), 0.15);
  }
}
