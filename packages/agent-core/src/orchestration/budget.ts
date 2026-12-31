import { ReliabilityError } from '@research/reliability';
import { LLMError, type LLMGateway, type TokenUsage } from '@research/llm';
import { MetricsCollector } from '@research/metrics';
import type { OrchestratorConfig } from './types.ts';

export type Gateway = Pick<LLMGateway, 'generateStructured' | 'generateWithTools'>;

export class ObjectiveBudget {
  readonly start = performance.now();
  readonly metrics = new MetricsCollector();
  readonly deadline = new AbortController();
  readonly signal: AbortSignal;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly stats = {
    planningMs: 0, executionMs: 0, evaluationMs: 0, planningCalls: 0,
    retries: 0, replans: 0, taskSuccesses: 0, taskFailures: 0,
  };
  persist?: (pending: boolean) => Promise<void>;
  attempts = 0;
  stop?: string;

  constructor(readonly limits: OrchestratorConfig, caller?: AbortSignal) {
    this.signal = caller ? AbortSignal.any([caller, this.deadline.signal]) : this.deadline.signal;
    this.timer = setTimeout(() => this.deadline.abort(), limits.maxDurationMs);
  }

  remaining() {
    const { llm, tools } = this.metrics.snapshot();
    return {
      maxLLMCalls: this.limits.maxLLMCalls - llm.inferenceCalls,
      maxTokens: this.limits.maxTokens - (llm.totalTokens ?? 0),
      maxToolCalls: this.limits.maxToolCalls - tools.executions,
      maxDurationMs: Math.ceil(this.limits.maxDurationMs - (performance.now() - this.start)),
      taskAttempts: this.limits.maxTaskAttempts - this.attempts,
      revisions: this.limits.maxRevisions - this.stats.replans,
      planningCalls: this.limits.maxPlanningCalls - this.stats.planningCalls,
    };
  }

  check() {
    const left = this.remaining();
    if (this.deadline.signal.aborted || left.maxDurationMs <= 0) this.stop = 'deadline_exceeded';
    else if (this.signal.aborted) this.stop = this.signal.reason instanceof ReliabilityError && this.signal.reason.category==='timeout'?'deadline_exceeded':'cancelled';
    else if (left.maxTokens < 0) this.stop = 'max_tokens';
    if (this.stop) throw new Error(this.stop);
    return left;
  }

  halt(reason: string): never {
    this.stop = reason;
    throw new Error(reason);
  }

  async timed<T>(phase: 'planningMs' | 'executionMs' | 'evaluationMs', fn: () => Promise<T>) {
    const start = performance.now();
    try { return await fn(); }
    finally { this.stats[phase] += performance.now() - start; }
  }

  // All structured calls disable internal retries so each admission covers one inference.
  async infer<T extends { usage?: TokenUsage }>(planning: boolean, fn: () => Promise<T>) {
    const left = this.check();
    if (left.maxLLMCalls <= 0) this.halt('max_llm_calls');
    if (left.maxTokens <= 0) this.halt('max_tokens');
    if (planning && left.planningCalls <= 0) this.halt('max_planning_calls');
    if (planning) this.stats.planningCalls++;
    const start = performance.now();
    await this.persist?.(true);
    this.check();
    let usage: TokenUsage | undefined;
    try {
      const response = await fn();
      usage = response.usage;
      return response;
    } catch (error) {
      if (error instanceof LLMError) usage = error.stats?.usage;
      throw error;
    } finally {
      this.metrics.recordInference(performance.now() - start, usage);
      await this.persist?.(false);
    }
  }
}
