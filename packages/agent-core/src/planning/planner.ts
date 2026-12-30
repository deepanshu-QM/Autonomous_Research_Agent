import { LLMError, type LLMGateway } from '@research/llm';
import { MetricsCollector } from '@research/metrics';
import type { ToolRegistry } from '@research/tools';
import { PlanSchema, PlanningConfigSchema, PlanningRequestSchema } from './schemas.ts';
import { validatePlan } from './validator.ts';
import type { Plan, PlanningConfig, PlanningMetrics, PlanningRequest, PlanningResult, PlanValidationError } from './types.ts';
import { ContextRuntime, type ContextOptions } from '../context/runtime.ts';

interface PlannerOptions {
  context?: ContextOptions;
  runtime?: ContextRuntime;
  gateway: Pick<LLMGateway, 'generateStructured'>;
  registry: Pick<ToolRegistry, 'describeAvailable'>;
  permissions: ReadonlySet<string>;
  config?: Partial<PlanningConfig>;
}

type PlanningError = Extract<PlanningResult, { success: false }>['error'];

export class Planner {
  readonly config: Readonly<PlanningConfig>;
  private readonly options: PlannerOptions;

  constructor(options: PlannerOptions) {
    this.config = Object.freeze(PlanningConfigSchema.parse(options.config ?? {}));
    this.options = { ...options, permissions: new Set(options.permissions) };
  }

  async plan(request: PlanningRequest): Promise<PlanningResult> {
    const { objective, signal: caller } = PlanningRequestSchema.parse(request);
    const { gateway, registry, permissions } = this.options;
    const { maxTasks, maxAttempts, maxDurationMs, maxDependenciesPerTask } = this.config;
    const collector = new MetricsCollector();
    const runtime = this.options.runtime ?? new ContextRuntime(this.options.context);
    let attempts = 0;
    let validationFailures = 0;
    const deadline = new AbortController();
    const expires = performance.now() + maxDurationMs;
    const timeout = Symbol('planning deadline');
    const timer = setTimeout(() => deadline.abort(timeout), maxDurationMs);
    const signal = caller ? AbortSignal.any([caller, deadline.signal]) : deadline.signal;

    function metrics(generatedTasks: number): PlanningMetrics {
      const { llm, totalDurationMs } = collector.snapshot();
      return {
        context: runtime.metrics.filter(m => m.phase === 'planning'),
        attempts, validationFailures, generatedTasks, inferenceCalls: llm.inferenceCalls,
        inputTokens: llm.inputTokens, outputTokens: llm.outputTokens, totalTokens: llm.totalTokens,
        usageComplete: llm.usageComplete, inferenceLatencyMs: llm.latencyMs, totalPlanningDurationMs: totalDurationMs,
      };
    }
    function failed(error: PlanningError): PlanningResult {
      return { success: false, objective, error, metrics: metrics(0) };
    }
    function interrupted(): PlanningResult | undefined {
      if (performance.now() >= expires) deadline.abort(timeout);
      if (!signal.aborted) return;
      return signal.reason === timeout
        ? failed({ code: 'TIMEOUT', message: 'Planning deadline exceeded.' })
        : failed({ code: 'CANCELLED', message: 'Planning cancelled.' });
    }

    try {
      const stopped = interrupted();
      if (stopped) return stopped;
      const definitions = registry.describeAvailable(permissions);
      const allowed = new Set(definitions.map(tool => tool.name));
      const prompt = [
        'Decompose the objective into a compact plan. Do not solve it or execute tools.',
        'Use unique IDs T1, T2, ... . dependencies lists prerequisite IDs only. Use [] for roots.',
        'Use short titles, descriptions and expectedOutcome. requiredCapabilities lists exact tool names, never grants.',
        'Use [] for reasoning-only tasks. Do not invent tools or dependencies. Avoid cycles.',
        `Use 1 to ${maxTasks} tasks with at most ${maxDependenciesPerTask} prerequisites each.`,
        `Available tool definitions: ${JSON.stringify(definitions)}`,
      ].join('\n');
      let issue: PlanValidationError | undefined;
      while (attempts < maxAttempts) {
        const stop = interrupted();
        if (stop) return stop;
        const correction = issue ? `\nRegenerate the complete plan. ${issue.code}: ${issue.message} ${issue.taskId ?? ''}` : '';
        const start = performance.now();
        attempts++;
        let candidate: Plan;
        try {
          const response = await runtime.structured(gateway, 'planning', {
            messages: [{ role: 'system', content: prompt + correction }, { role: 'user', content: objective }],
            signal,
          }, PlanSchema);
          collector.recordInference(performance.now() - start, response.usage);
          candidate = response.data;
        } catch (error) {
          if (error instanceof LLMError && (error.code === 'CONTEXT_OVERFLOW' || error.code === 'INVALID_CONTEXT')) {
            return failed({ code: error.code, message: error.message });
          }
          const stats = error instanceof LLMError ? error.stats : undefined;
          if (stats?.attempts !== 0) collector.recordInference(performance.now() - start, stats?.usage);
          const stop = interrupted();
          if (stop) return stop;
          if (error instanceof LLMError && (error.code === 'INVALID_JSON' || error.code === 'SCHEMA_VALIDATION_ERROR')) {
            validationFailures++;
            issue = { code: 'INVALID_PLAN_STRUCTURE', message: 'Return valid JSON matching the complete task schema.' };
            continue;
          }
          if (error instanceof LLMError && (error.code === 'TIMEOUT' || error.code === 'CANCELLED')) {
            return failed({ code: error.code, message: 'Planning inference interrupted.' });
          }
          return failed({ code: 'PROVIDER_ERROR', message: 'Structured planning request failed.' });
        }
        const checked = validatePlan(candidate, allowed, this.config);
        const afterValidation = interrupted();
        if (afterValidation) return afterValidation;
        if (checked.success) return { ...checked, objective, metrics: metrics(checked.plan.tasks.length) };
        validationFailures++;
        issue = checked.error;
      }
      return failed(issue!);
    } finally {
      clearTimeout(timer);
    }
  }
}
