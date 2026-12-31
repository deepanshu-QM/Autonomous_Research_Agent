import { z } from 'zod';
import {
  Agent,
  AgentOrchestrator,
  ContextRuntime,
  contextConfig,
  type CheckpointManager,
  type MemoryManager,
  type ContextMetrics,
} from '@research/agent-core';
import { LLMGateway, LLMError, type ToolRequest } from '@research/llm';
import { ToolRegistry, ToolDispatcher, calculator, textAnalyzer, currentDateTime } from '@research/tools';
import {
  AgentTrajectory,
  type EvaluationTask,
  type EvaluationConfig,
  type ExperimentConfiguration,
} from './schemas.ts';

export interface Environment {
  gateway: LLMGateway;
  durable?: CheckpointManager;
  memory?: (project: string) => MemoryManager;
}
export type Input = Pick<EvaluationTask, 'objective' | 'allowed' | 'fault'> & {
  fixtures: { key: string; text: string }[];
};
export function inputOf(t: EvaluationTask): Input {
  return {
    objective: t.objective,
    allowed: [...t.allowed],
    fault: t.fault,
    fixtures: t.fixtures.map(({ key, text }) => ({ key, text })),
  };
}
export function emptyTrace(): AgentTrajectory {
  return {
    answer: '',
    status: 'failed',
    reason: 'execution_error',
    events: [],
    calls: [],
    plans: 0,
    validPlans: 0,
    edges: 0,
    met: 0,
    fanIn: 0,
    retries: 0,
    replans: 0,
    retrieved: [],
    compressions: 0,
    llm: 0,
    input: null,
    output: null,
    ms: 0,
    embeddings: 0,
    embeddingTokens: null,
  };
}
export async function execute(
  env: Environment,
  input: Input,
  c: ExperimentConfiguration,
  b: EvaluationConfig,
  run: string,
  caller?: AbortSignal,
) {
  const start = performance.now(),
    x = emptyTrace();
  const timer = AbortSignal.timeout(b.maxDurationMs);
  const signal = caller ? AbortSignal.any([caller, timer]) : timer;
  const registry = new ToolRegistry();
  registry.register(calculator);
  registry.register(textAnalyzer);
  registry.register({
    ...currentDateTime,
    async execute() {
      return { iso: '2026-01-01T00:00:00.000Z' };
    },
  });
  const permissions = new Set(
    [calculator, textAnalyzer, currentDateTime]
      .filter((t) => c.tools && input.allowed.some((k) => t.name === k))
      .flatMap((t) => t.permissions),
  );
  const base = new ToolDispatcher(registry);
  let fault = input.fault;
  const dispatcher = {
    registry,
    execute: async (...args: Parameters<ToolDispatcher['execute']>) => {
      const [call] = args;
      const item = x.calls.find((v) => v.success === null && v.name === call.name);
      const result =
        fault &&
        call.name === 'calculator' &&
        calculator.inputSchema.safeParse(call.arguments).success &&
        permissions.has('calculator:execute')
          ? {
              success: false as const,
              tool: call.name,
              durationMs: 0,
              error: { code: 'EXECUTION_FAILED' as const, message: 'Temporary fixture failure' },
            }
          : await base.execute(...args);
      if (!result.success && result.error?.message === 'Temporary fixture failure') fault = false;
      if (item) {
        x.events.push((result.success ? 'tool.success/' : 'tool.failure/') + call.name);
        item.success = result.success;
        if (result.success) item.output = z.json().parse(result.output);
        else item.error = result.error.code;
      }
      return result;
    },
  };
  let failedUsage: { inputTokens: number; outputTokens: number } | undefined;
  const gateway = {
    generateStructured: env.gateway.generateStructured.bind(env.gateway),
    async generateWithTools(req: ToolRequest) {
      x.llm++;
      const response = await env.gateway.generateWithTools(req).catch((err: unknown) => {
        if (err instanceof LLMError) failedUsage = err.stats?.usage;
        throw err;
      });
      for (const call of response.toolCalls) x.events.push('tool.request/' + call.name);
      for (const call of response.toolCalls)
        x.calls.push({ name: call.name, args: z.json().parse(call.arguments), success: null, id: call.id });
      return response;
    },
  };
  const profile = contextConfig({
    CONTEXT_WINDOW: String(b.window),
    CONTEXT_MAX_GENERATION: String(b.output),
  });
  const context = {
    config: { ...profile, strategy: c.optimized ? ('compressed' as const) : ('full' as const) },
    onMetrics(m: ContextMetrics) {
      if (['planning', 'replanning'].includes(m.phase) && !m.overflow) x.plans++;
      if (m.changed.length) {
        x.compressions++;
        x.events.push('context.compressed');
      }
      if (m.omitted.length) x.events.push('context.omitted');
      if (m.summaryCalls) x.events.push('context.summarized');
    },
  };
  const { maxDurationMs, maxLLMCalls, maxToolCalls, maxTokens } = b;
  const limits = { maxDurationMs, maxLLMCalls, maxToolCalls, maxTokens };
  function usage(llm: {
    inferenceCalls: number;
    usageComplete: boolean;
    inputTokens?: number | undefined;
    outputTokens?: number | undefined;
  }) {
    x.llm = llm.inferenceCalls;
    if (llm.usageComplete) {
      x.input = llm.inputTokens ?? null;
      x.output = llm.outputTokens ?? null;
    }
  }
  try {
    signal.throwIfAborted();
    if (!c.tools) {
      const response = await new ContextRuntime(context).tools(gateway, {
        messages: [
          {
            role: 'system',
            content: 'Complete the objective. Give only the requested final answer. No tools are available.',
          },
          { role: 'user', content: input.objective },
        ],
        tools: [],
        signal,
      });
      x.answer = response.content;
      x.input = response.usage?.inputTokens ?? null;
      x.output = response.usage?.outputTokens ?? null;
      if (response.content.trim() && !response.toolCalls.length) {
        x.status = 'completed';
        x.reason = 'final_response';
      }
    } else if (!c.planning) {
      const result = await new Agent({
        dispatcher,
        permissions,
        gateway,
        context,
        budget: { ...limits, maxIterations: maxLLMCalls },
        onEvent: (e) => x.events.push(e.type),
      }).run(input.objective, signal);
      x.status = result.run.status;
      x.reason = result.inferenceError ?? result.terminationReason;
      x.answer = result.answer ?? '';
      usage(result.metrics.llm);
      // Agent.measureInference records a failed call without the provider's truncation usage.
      if (failedUsage && result.metrics.llm.calls.filter((r) => !r.usage).length === 1) {
        x.input = (result.metrics.llm.inputTokens ?? 0) + failedUsage.inputTokens;
        x.output = (result.metrics.llm.outputTokens ?? 0) + failedUsage.outputTokens;
      }
    } else {
      const memory = c.memory ? env.memory?.(run) : undefined;
      if (c.memory && !memory) throw Error('Missing fixture store');
      if (memory) {
        if (
          memory.scope.project !== run ||
          memory.scope.kind !== 'user' ||
          memory.scope.owner !== 'evaluation'
        )
          throw Error('Unsafe memory scope');
        const keys = new Map<string, string>();
        for (const f of input.fixtures) {
          const m = await memory.write(
            {
              content: f.text,
              type: 'episodic',
              source: 'user',
              verification: 'user_asserted',
              importance: 1,
              confidence: 1,
              expires: null,
              refs: [f.key],
            },
            signal,
          );
          keys.set(m.id, f.key);
        }
        memory.onRetrieved = (ids) => {
          x.events.push('memory.retrieved');
          x.retrieved.push(...ids.map((id) => keys.get(id) ?? id));
        };
      }
      const config = { ...limits, maxRevisions: c.replanning ? 2 : 0 };
      const agent = new AgentOrchestrator({
        dispatcher,
        permissions,
        gateway,
        context,
        config,
        onEvent: (e) => x.events.push(e.type + (e.taskId ? '/' + e.taskId : '')),
        ...(memory && { memory }),
      });
      if (env.durable) x.objectiveId = await env.durable.create(input.objective, config);
      const result =
        env.durable && x.objectiveId
          ? await agent.resume(env.durable, x.objectiveId, signal)
          : await agent.run(input.objective, signal);
      // Score the terminal task answer without the display prefix used by synthesize().
      x.answer = result.attempts.findLast((a) => a.evaluation.status === 'success')?.answer ?? '';
      x.status = result.status;
      x.reason = result.terminationReason;
      x.retries = result.metrics.retries;
      x.replans = result.metrics.replans;
      x.embeddings = (result.metrics.memory?.embeddingCalls ?? 0) + (memory?.metrics.embeddingCalls ?? 0);
      if (result.metrics.memory?.retrievalFailures) x.events.push('memory.failed');
      if (
        result.metrics.memory &&
        !result.metrics.memory.missingEmbeddingUsage &&
        !memory?.metrics.missingEmbeddingUsage
      )
        x.embeddingTokens =
          (result.metrics.memory.embeddingTokens ?? 0) + (memory?.metrics.embeddingTokens ?? 0);
      usage(result.metrics.llm);
      let revision = 0;
      const done = new Set<string>();
      for (const e of result.events) {
        if (e.type === 'plan.validated' || e.type === 'plan.revised') x.validPlans++;
        if (e.type === 'plan.revised') revision++;
        if (e.type === 'task.completed' && e.taskId) done.add(e.taskId);
        if (e.type === 'task.started') {
          const plan = result.revisions[revision]?.previous ?? result.execution?.plan;
          const parents = plan?.tasks.find((t) => t.id === e.taskId)?.dependencies ?? [];
          x.edges += parents.length;
          x.met += parents.filter((id) => done.has(id)).length;
          x.fanIn = Math.max(x.fanIn, parents.length);
        }
      }
    }
  } catch (err) {
    x.reason = err instanceof LLMError ? err.code : 'environment_error';
    if (err instanceof LLMError && err.stats?.usage) {
      x.input = err.stats.usage.inputTokens;
      x.output = err.stats.usage.outputTokens;
    }
  }
  if (signal.aborted) {
    x.status = 'failed';
    x.reason = caller?.aborted ? 'cancelled' : 'deadline_exceeded';
  }
  x.ms = performance.now() - start;
  return AgentTrajectory.parse(x);
}
