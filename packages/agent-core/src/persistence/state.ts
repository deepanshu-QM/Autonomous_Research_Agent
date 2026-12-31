import { ContextMetricsSchema, ContextSummarySchema } from '../context/schemas.ts';
import { z } from 'zod';
import { ObjectiveRunSchema, ObjectiveResultSchema, OrchestratorConfigSchema } from '../orchestration/schemas.ts';
import { TaskScheduler } from '../planning/index.ts';

export const RunStatus = z.enum(['pending', 'running', 'interrupted', 'completed', 'partially_completed',
  'failed', 'cancelled', 'budget_exhausted', 'recovery_required']);
export type RunStatus = z.infer<typeof RunStatus>;
const count = z.int().nonnegative();
const call = z.object({ id: z.string().optional(), name: z.string(), arguments: z.json() });
const observation = z.object({ tool: z.string(), durationMs: z.number().nonnegative() });
const result = z.discriminatedUnion('success', [
  observation.extend({ success: z.literal(true), output: z.json() }),
  observation.extend({ success: z.literal(false), error: z.object({
    code: z.enum(['UNKNOWN_TOOL', 'INVALID_ARGUMENTS', 'PERMISSION_DENIED', 'EXECUTION_FAILED',
      'TIMEOUT', 'CANCELLED', 'INVALID_OUTPUT','BACKPRESSURE','RATE_LIMIT']), message: z.string(),
  }) }),
]);
const operation = z.object({
  key: z.string(), call, safety: z.enum(['safe', 'external', 'manual']),
  status: z.enum(['pending', 'confirmed', 'uncertain']), result: result.optional(), dispatches: count,
});
export const Attempt = z.object({
  key: z.string(), task: z.string(), revision: count, attempt: count, context: z.string(),
  status: z.enum(['running', 'success', 'failure', 'uncertain', 'interrupted']),
  responses: z.array(z.object({ model: z.string(), content: z.string(), toolCalls: z.array(call) })),
  operations: z.array(operation),
});
export type Attempt = z.infer<typeof Attempt>;
const metrics = ObjectiveResultSchema.shape.metrics.shape;
export const Snapshot = z.strictObject({
  memoryBinding: z.string().optional(),
  summaries: z.array(ContextSummarySchema).default([]), contextMetrics: z.array(ContextMetricsSchema).default([]),
  securityBinding:z.string().optional(), format: z.literal(1), run: ObjectiveRunSchema, limits: OrchestratorConfigSchema,
  deadline: z.number().int(), attempts: z.array(Attempt),
  messages: z.array(z.object({ attempt: z.string(), message: z.json() })),
  stats: z.object({ planningMs: z.number(), executionMs: z.number(), evaluationMs: z.number(),
    planningCalls: count, retries: count, replans: count, taskSuccesses: count, taskFailures: count }),
  calls: metrics.llm.shape.calls, tools: metrics.toolRecords, pendingInference: z.boolean(),
  final: ObjectiveResultSchema.optional(),
});
export type Snapshot = z.infer<typeof Snapshot>;

export function restoreScheduler(data: Snapshot, allowed: Set<string>) {
  const execution = data.run.execution;
  if (!execution) return;
  const scheduler = new TaskScheduler(execution.plan, allowed);
  if (execution.states.length !== execution.plan.tasks.length) throw new Error('Missing task states');
  for (const id of scheduler.getExecutionOrder()) {
    const state = execution.states.find(s => s.taskId === id);
    if (!state) throw new Error('Missing task');
    if (state.status === 'completed') {
      if (!state.result?.success || !data.run.attempts.some(a => a.taskId === id && a.evaluation.status === 'success')) {
        throw new Error('Missing verified result');
      }
      scheduler.startTask(id);
      scheduler.completeTask(id, state.result.output);
    } else if (state.status === 'failed') {
      if (!state.result || state.result.success) throw new Error('Missing failure');
      scheduler.startTask(id);
      scheduler.failTask(id, state.result.error);
    } else if (state.result || !['ready', 'pending', 'running', 'blocked'].includes(state.status) ||
        scheduler.getTaskState(id).status !== (state.status === 'running' ? 'ready' : state.status)) {
      throw new Error('Invalid recovery state');
    }
  }
  return { plan: execution.plan, scheduler };
}
