import { ContextMetricsSchema } from '../context/schemas.ts';
import { z } from 'zod';
import { PlanSchema, TaskIdSchema, TaskResultSchema, TaskStatusSchema } from '../planning/index.ts';

const count = z.int().nonnegative();
const duration = z.number().nonnegative();
export const OrchestratorConfigSchema = z.strictObject({
  maxPlanningCalls: count.default(4),
  maxLLMCalls: count.default(30),
  maxToolCalls: count.default(20),
  maxTaskAttempts: count.default(16),
  attemptsPerTask: z.int().positive().default(2),
  maxRevisions: count.default(2),
  maxTokens: count.default(50000),
  maxDurationMs: z.int().positive().max(2147483647).default(900000),
});
export const TaskEvaluationSchema = z.strictObject({
  status: z.enum(['success', 'failure', 'uncertain']),
  reason: z.string().trim().min(1).max(500),
});
export const TaskExecutionResultSchema = z.strictObject({
  taskId: TaskIdSchema, attempt: count, revision: count,
  evaluation: TaskEvaluationSchema, evidence: z.array(z.json()), answer: z.string().optional(),
});
export const RecoveryDecisionSchema = z.enum(['retry', 'replan', 'stop']);
export const PlanExecutionStateSchema = z.strictObject({
  plan: PlanSchema,
  states: z.array(z.strictObject({ taskId: TaskIdSchema, status: TaskStatusSchema, result: TaskResultSchema.optional() })),
});
export const ReplanningRequestSchema = PlanExecutionStateSchema.extend({
  objective: z.string(), failures: z.array(TaskExecutionResultSchema),
});
export const PlanRevisionSchema = z.strictObject({
  previous: PlanSchema, revised: PlanSchema, cause: z.string(),
});
export const ExecutionEventSchema = z.strictObject({
  type: z.enum(['objective.started', 'plan.generated', 'plan.validated', 'task.scheduled',
    'task.started', 'task.completed', 'task.failed', 'evaluation.completed', 'retry.scheduled',
    'replanning.started', 'plan.revised', 'objective.completed', 'objective.partially_completed',
    'objective.failed', 'objective.cancelled']),
  elapsedMs: duration, taskId: TaskIdSchema.optional(), detail: z.string().optional(),
});
export const ObjectiveRunSchema = z.strictObject({
  id: z.string(), objective: z.string(), events: z.array(ExecutionEventSchema),
  attempts: z.array(TaskExecutionResultSchema), revisions: z.array(PlanRevisionSchema),
  execution: PlanExecutionStateSchema.optional(),
});
const usage = z.object({ inputTokens: count, outputTokens: count, totalTokens: count });
export const ObjectiveResultSchema = ObjectiveRunSchema.extend({
  status: z.enum(['completed', 'partial', 'failed', 'cancelled']),
  degraded: z.array(z.string()).optional(),
  terminationReason: z.string(), answer: z.string(),
  metrics: z.object({
    memory: z.record(z.string(),duration).optional(),
    context: z.array(ContextMetricsSchema).optional(),
    terminationReason: z.string(), planningMs: duration, executionMs: duration, evaluationMs: duration, totalDurationMs: duration,
    planningCalls: count, retries: count, replans: count, taskSuccesses: count, taskFailures: count,
    llm: usage.partial().extend({ inferenceCalls: count, usageComplete: z.boolean(), latencyMs: duration,
      calls: z.array(z.object({ latencyMs: duration, usage: usage.optional() })) }),
    tools: z.object({ executions: count, successes: count, failures: count, latencyMs: duration }),
    toolRecords: z.array(z.object({ tool: z.string(), success: z.boolean(), durationMs: duration })),
  }),
});
