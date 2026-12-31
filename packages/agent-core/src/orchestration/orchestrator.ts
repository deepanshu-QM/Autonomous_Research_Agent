import {ApprovalPending,guardInput} from '@research/security';
import { activeReliability, classify, observe, ReliabilityError } from '@research/reliability';
import { MemoryExtractor, Selection, memoryText, type MemoryManager } from '../memory/index.ts';
import { LLMError } from '@research/llm';
import { z } from 'zod';
import { CheckpointManager, type Session } from '../persistence/checkpoints.ts';
import { restoreScheduler } from '../persistence/state.ts';
import { replay } from '../persistence/replay.ts';
import { evidenceView } from '../context/evidence.ts';
import { ContextRuntime, type ContextOptions } from '../context/runtime.ts';
import { Agent } from '../agent.ts';
import type { AgentConfig } from '../types.ts';
import { Planner, TaskScheduler, type Plan, type Task } from '../planning/index.ts';
import { ObjectiveBudget, type Gateway } from './budget.ts';
import { TaskContextBuilder } from './context-builder.ts';
import { TaskEvaluator } from './evaluator.ts';
import { RecoveryPolicy } from './recovery-policy.ts';
import { revise } from './replanning.ts';
import { synthesize } from './synthesis.ts';
import { ObjectiveResultSchema, OrchestratorConfigSchema } from './schemas.ts';
import type { ExecutionEvent, ObjectiveResult, ObjectiveRun, OrchestratorConfig } from './types.ts';

export interface OrchestratorOptions extends Pick<AgentConfig, 'dispatcher' | 'permissions'> {
  gateway: Gateway;
  memory?: MemoryManager;
  context?: ContextOptions;
  config?: Partial<OrchestratorConfig>;
  onEvent?: (event: ExecutionEvent) => void;
}

export class AgentOrchestrator {
  private readonly options: OrchestratorOptions;
  readonly config: Readonly<OrchestratorConfig>;

  constructor(options: OrchestratorOptions) {
    this.options = { ...options, permissions: new Set(options.permissions) };
    this.config = Object.freeze(OrchestratorConfigSchema.parse(options.config ?? {}));
  }

  async run(objective: string, signal?: AbortSignal): Promise<ObjectiveResult> {
    await guardInput(objective);
    return this.executeObjective(objective, signal);
  }

  async resume(manager: CheckpointManager, id: string, signal?: AbortSignal) {
    const { dispatcher, permissions } = this.options;
    const allowed = new Set(dispatcher.registry.describeAvailable(permissions).map((t) => t.name));
    return manager.resume(id, allowed, (session) =>
      this.executeObjective(
        session.data.run.objective,
        signal ? AbortSignal.any([signal, session.lost.signal]) : session.lost.signal,
        session,
      ),
    );
  }

  private async executeObjective(
    objective: string,
    signal?: AbortSignal,
    session?: Session,
  ): Promise<ObjectiveResult> {
    const reliability = activeReliability();
    const { gateway, dispatcher, permissions, onEvent } = this.options;
    const { registry } = dispatcher;
    const allowed = new Set(registry.describeAvailable(permissions).map((t) => t.name));
    const data = session?.data;
    const memory = this.options.memory?.session();
    if (data) {
      const binding = JSON.stringify(memory?.scope ?? null);
      if ((data.memoryBinding ?? (data.run.events.length ? 'null' : binding)) !== binding)
        throw Error('Memory scope changed');
      data.memoryBinding = binding;
    }
    const limits = data
      ? {
          ...data.limits,
          maxDurationMs: Math.max(1, Math.min(data.limits.maxDurationMs, data.deadline - Date.now())),
        }
      : this.config;
    const budget = new ObjectiveBudget(limits, signal);
    if (data) {
      if (data.deadline <= Date.now()) budget.stop = 'deadline_exceeded';
      Object.assign(budget.stats, data.stats);
      budget.attempts = data.attempts.length;
      for (const call of data.calls) budget.metrics.recordInference(call.latencyMs, call.usage);
      for (const tool of data.tools) budget.metrics.recordTool(tool);
    }
    const elapsedBefore = data ? Math.max(0, data.limits.maxDurationMs - limits.maxDurationMs) : 0;
    const runtime = new ContextRuntime(this.options.context, budget, gateway, data?.summaries);
    if (data) runtime.metrics.push(...data.contextMetrics);
    const { stats } = budget;
    const run: ObjectiveRun = data?.run ?? {
      id: crypto.randomUUID(),
      objective,
      events: [],
      attempts: [],
      revisions: [],
    };
    const builder = new TaskContextBuilder();
    const evaluator = new TaskEvaluator();
    const recovery = new RecoveryPolicy();
    let active = data ? restoreScheduler(data, allowed) : undefined;
    const usedUnsafe = new Set(
      data?.attempts
        .filter((a) => a.status !== 'running')
        .flatMap((a) => a.operations.filter((op) => op.safety === 'manual').map((op) => op.call.name)),
    );

    function capture(pending = false) {
      if (!data) return;
      if (active) run.execution = { plan: active.plan, states: active.scheduler.snapshot() };
      const measured = budget.metrics.snapshot();
      data.stats = { ...stats };
      data.contextMetrics = runtime.metrics;
      data.tools = measured.toolRecords;
      data.calls = measured.llm.calls;
      data.pendingInference = pending;
      if (pending) data.calls.push({ latencyMs: 0 });
    }
    async function checkpoint() {
      capture();
      if (session) await observe('checkpoint', () => session.save(true));
    }
    if (session)
      budget.persist = async (pending) => {
        capture(pending);
        await session.save();
      };

    function emit(type: ExecutionEvent['type'], taskId?: string, detail?: string) {
      const event = { type, taskId, detail, elapsedMs: elapsedBefore + performance.now() - budget.start };
      run.events.push(event);
      try {
        onEvent?.(structuredClone(event));
      } catch {
        /* Observers cannot control execution. */
      }
    }

    async function recall(text: string) {
      runtime.memory = '';
      if (!memory) return;
      try {
        const search = (signal: AbortSignal) => memory!.search({ text: text.slice(0, 4000) }, signal);
        const found = reliability
          ? await reliability.timed('memory', budget.signal, search)
          : await search(budget.signal);
        runtime.memory = memoryText(found.results);
      } catch (error) {
        budget.check();
        runtime.degraded.add('memory');
        reliability?.event('memory', 'degraded', classify(error).category);
      }
    }

    function checkDependency() {
      budget.check();
      if (reliability && !reliability.accepting) throw new ReliabilityError('shutdown');
      if (runtime.dependencyFailure) throw new Error('Required dependency failed');
    }

    async function finish(reason: string) {
      if (
        session &&
        ((reliability && !reliability.accepting) ||
          [
            'network',
            'database',
            'timeout',
            'open',
            'provider',
            'server',
            'rate_limit',
            'backpressure',
            'shutdown',
          ].includes(runtime.dependencyFailure ?? ''))
      ) {
        // Keep the last fenced head resumable. Never replace it with cancelled task states.
        throw new ReliabilityError(reliability && !reliability.accepting ? 'shutdown' : 'provider');
      }
      if (reason === 'completed' && runtime.degraded.size) reason = 'degraded';
      if (active) run.execution = { plan: active.plan, states: active.scheduler.snapshot() };
      if (
        memory &&
        !runtime.dependencyFailure &&
        !budget.stop &&
        !budget.signal.aborted &&
        run.attempts.length
      ) {
        try {
          let { candidates } = new MemoryExtractor().extract(run, memory.config.extractions);
          const left = budget.check();
          if (
            memory.config.modelExtraction &&
            candidates.length &&
            left.maxLLMCalls > 0 &&
            left.maxTokens > 0
          ) {
            const before = budget.metrics.snapshot().llm.inferenceCalls;
            try {
              const choice = await runtime.structured(
                gateway,
                'memory_extraction',
                {
                  signal: budget.signal,
                  messages: [
                    {
                      role: 'system',
                      content: 'Select useful experience indices, zero based. Return indices only.',
                    },
                    { role: 'user', content: JSON.stringify(candidates.map((c) => c.content)) },
                  ],
                },
                Selection,
              );
              candidates = candidates.filter((_, i) => choice.data.indices.includes(i));
            } finally {
              memory.metrics.llmCalls += budget.metrics.snapshot().llm.inferenceCalls - before;
            }
          }
          for (const draft of candidates) {
            budget.check();
            session?.assertOwned();
            memory.metrics.extractions++;
            await memory.write(draft, budget.signal);
          }
          await memory.measureStorage();
        } catch {
          memory.metrics.extractionFailures++;
          runtime.degraded.add('extraction');
          if (reason === 'completed') reason = 'degraded';
        }
        session?.assertOwned();
        if (budget.signal.aborted || budget.stop)
          reason = budget.stop ?? (signal?.aborted ? 'cancelled' : 'deadline_exceeded');
      }
      // Cancel descendants first. Cancelling a parent would immediately block them.
      if (reason !== 'completed' && active) {
        for (const state of active.scheduler.snapshot().reverse()) {
          if (['running', 'pending', 'ready'].includes(state.status))
            active.scheduler.cancelTask(state.taskId);
        }
      }
      const states = active?.scheduler.snapshot() ?? [];
      if (active) run.execution = { plan: active.plan, states };
      const status =
        reason === 'cancelled'
          ? 'cancelled'
          : reason === 'completed' && states.length && states.every((s) => s.status === 'completed')
            ? 'completed'
            : states.some((s) => s.status === 'completed')
              ? 'partial'
              : 'failed';
      emit(status === 'partial' ? 'objective.partially_completed' : `objective.${status}`, undefined, reason);
      capture();
      return ObjectiveResultSchema.parse({
        ...run,
        status,
        terminationReason: reason,
        answer: synthesize(states),
        ...(runtime.degraded.size && { degraded: [...runtime.degraded] }),
        metrics: {
          ...budget.metrics.snapshot(),
          ...stats,
          ...(memory ? { memory: memory.metrics } : {}),
          context: runtime.metrics,
          terminationReason: reason,
          totalDurationMs: elapsedBefore + performance.now() - budget.start,
        },
      });
    }

    async function execute(task: Task, scheduler: TaskScheduler, attempt: number, previous?: string) {
      await recall([task.title, task.description, ...task.requiredCapabilities, objective].join(' '));
      const left = budget.check();
      let entry = data?.attempts.at(-1);
      const continuing = entry?.status === 'running';
      if (!continuing && !left.taskAttempts) budget.halt('max_task_attempts');
      if (!left.maxLLMCalls) budget.halt('max_llm_calls');
      if (!left.maxTokens) budget.halt('max_tokens');
      if (!continuing && !left.maxToolCalls && task.requiredCapabilities.length)
        budget.halt('max_tool_calls');
      if (continuing && entry && entry.task !== task.id) session?.reconcile();
      const context =
        continuing && entry
          ? entry.context
          : builder.build(objective, task, scheduler, budget, previous, run.revisions.length);
      if (!continuing) {
        budget.attempts++;
        emit('task.started', task.id, String(attempt));
        if (data) {
          entry = {
            key: run.id + '/' + data.attempts.length,
            task: task.id,
            revision: run.revisions.length,
            attempt,
            context,
            status: 'running',
            operations: [],
            responses: [],
          };
          data.attempts.push(entry);
          await checkpoint();
        }
      }
      const io: Pick<AgentConfig, 'gateway' | 'dispatcher'> =
        session && entry
          ? replay(session, entry, budget, runtime, gateway, dispatcher)
          : {
              dispatcher,
              gateway: {
                generateWithTools: (request) =>
                  runtime.tools(gateway, request, run.id + '/' + budget.attempts),
              },
            };
      const agent = new Agent({
        ...io,
        permissions,
        contextManaged: true,
        durableReplay: !!session,
        allowedTools: new Set(task.requiredCapabilities),
        usedUnsafe,
        budget: {
          maxLLMCalls: left.maxLLMCalls + (entry?.responses.length ?? 0),
          maxToolCalls: left.maxToolCalls + (entry?.operations.filter((o) => o.result).length ?? 0),
          maxTokens: left.maxTokens,
          maxDurationMs: left.maxDurationMs,
        },
      });
      const result = await budget.timed('executionMs', () => agent.run(context, budget.signal));
      session?.assertOwned();
      checkDependency();
      const evidence = result.steps.flatMap((s) =>
        s.observations.map((o, i) => {
          if (!session) budget.metrics.recordTool(o);
          return z.json().parse({ call: s.toolCalls[i], observation: o });
        }),
      );
      budget.check();
      if (
        result.steps.some((step) =>
          step.observations.some((o) => !o.success && o.error.code === 'PERMISSION_DENIED'),
        )
      )
        budget.halt('permission_denied');
      if (
        ['max_llm_calls', 'max_tool_calls', 'max_tokens', 'deadline_exceeded'].includes(
          result.terminationReason,
        )
      ) {
        budget.halt(result.terminationReason);
      }
      const others = scheduler.snapshot().filter((s) => s.taskId !== task.id);
      const completed = others.every((s) => s.status === 'completed')
        ? others.map((s) => ({
            taskId: s.taskId,
            output: s.result?.success ? evidenceView(s.result.output) : undefined,
          }))
        : undefined;
      const review = () => evaluator.evaluate(task, context, result, budget, gateway, runtime, completed);
      const evaluation = await budget.timed('evaluationMs', () =>
        reliability ? reliability.timed('evaluation', budget.signal, review) : review(),
      );
      checkDependency();
      if (entry) entry.status = evaluation.status;
      run.attempts.push({
        taskId: task.id,
        answer: result.answer,
        evidence,
        attempt,
        revision: run.revisions.length,
        evaluation,
      });
      emit('evaluation.completed', task.id, evaluation.status);
      budget.check();
      return { evaluation, answer: result.answer, evidence };
    }

    if (!run.events.length) emit('objective.started');
    try {
      budget.check();
      if (!active) {
        if (!budget.remaining().planningCalls) budget.halt('max_planning_calls');
        await recall(objective);
        const planner = new Planner({
          gateway,
          runtime,
          registry,
          permissions,
        });
        const plan = (signal: AbortSignal) => planner.plan({ objective, signal });
        const initial = await budget.timed('planningMs', () =>
          reliability ? reliability.timed('planning', budget.signal, plan) : plan(budget.signal),
        );
        checkDependency();
        if (!initial.success) return await finish(initial.error.code);
        emit('plan.generated');
        active = { plan: initial.plan, scheduler: new TaskScheduler(initial.plan, allowed) };
        emit('plan.validated');
        await checkpoint();
      }

      while (true) {
        budget.check();
        const scheduler: TaskScheduler = active.scheduler;
        const failed = scheduler.snapshot().find((s) => s.status === 'failed');
        if (failed) {
          if (!failed.result || failed.result.success || stats.replans > limits.maxRevisions)
            return await finish('invalid_revision');
          await recall(failed.result.error + ' ' + objective);
          const previousPlan: Plan = active.plan;
          try {
            const revision = () =>
              revise(
                {
                  objective,
                  plan: previousPlan,
                  states: scheduler.snapshot(),
                  failures: run.attempts.filter((a) => a.evaluation.status !== 'success'),
                },
                allowed,
                gateway,
                budget,
                runtime,
              );
            active = await budget.timed('planningMs', () =>
              observe('replanning', () =>
                reliability ? reliability.timed('planning', budget.signal, revision) : revision(),
              ),
            );
          } catch (error) {
            checkDependency();
            if (
              error instanceof LLMError &&
              !['INVALID_JSON', 'SCHEMA_VALIDATION_ERROR'].includes(error.code)
            ) {
              return await finish(error.code);
            }
            return await finish('invalid_revision');
          }
          run.revisions.push({ previous: previousPlan, revised: active.plan, cause: failed.result.error });
          emit('plan.revised', failed.taskId);
          await checkpoint();
          continue;
        }
        checkDependency();
        const task = await observe('scheduling', async () => scheduler.getReadyTasks()[0]);
        if (!task)
          return await finish(
            scheduler.snapshot().every((s) => s.status === 'completed') ? 'completed' : 'recovery_exhausted',
          );
        const prior = data?.attempts.at(-1);
        const same = prior && prior.task === task.id && prior.revision === run.revisions.length;
        const firstAttempt = same ? prior.attempt + Number(prior.status !== 'running') : 1;
        if (!same) emit('task.scheduled', task.id);
        scheduler.startTask(task.id);
        let previous = same ? run.attempts.at(-1)?.evaluation.reason : undefined;
        for (let attempt = firstAttempt; ; attempt++) {
          checkDependency();
          const output = await observe('task', () => execute(task, scheduler, attempt, previous), {
            objectiveId: run.id,
            revisionId: run.revisions.length,
            taskId: task.id,
            attemptId: attempt,
          });
          const { status, reason } = output.evaluation;
          if (status === 'success') {
            scheduler.completeTask(task.id, { answer: output.answer, evidence: output.evidence });
            stats.taskSuccesses++;
            emit('task.completed', task.id);
            await checkpoint();
            break;
          }
          stats.taskFailures++;
          emit('task.failed', task.id, reason);
          const decision = recovery.decide(
            budget,
            attempt,
            task.requiredCapabilities.some((c) => usedUnsafe.has(c)) ||
              !!data?.attempts.at(-1)?.operations.some((op) => op.safety === 'external'),
          );
          if (decision === 'retry') {
            const left = budget.check();
            if (!left.maxLLMCalls) budget.halt('max_llm_calls');
            if (!left.maxTokens) budget.halt('max_tokens');
            if (!left.maxToolCalls && task.requiredCapabilities.length) budget.halt('max_tool_calls');
            stats.retries++;
            previous = reason;
            emit('retry.scheduled', task.id);
            await checkpoint();
            continue;
          }
          scheduler.failTask(task.id, reason);
          if (decision === 'stop') {
            if (!budget.remaining().taskAttempts) budget.halt('max_task_attempts');
            return await finish('recovery_exhausted');
          }
          stats.replans++;
          emit('replanning.started', task.id);
          await checkpoint();
          break;
        }
      }
    } catch (error) {
      session?.assertOwned();
      if(error instanceof ApprovalPending){await session?.save(true);throw error}
      if (classify(error).category === 'timeout' && !budget.stop) runtime.dependencyFailure = 'timeout';
      return await finish(
        budget.stop ??
          runtime.dependencyFailure ??
          (error instanceof z.ZodError ? 'invalid_input' : 'execution_error'),
      );
    } finally {
      clearTimeout(budget.timer);
    }
  }
}
