import { ContextMetricsSchema } from '../context/schemas.ts';
import { z } from 'zod';

export const TaskIdSchema = z.string().max(16).regex(/^T[1-9][0-9]*$/);
export const TaskDependencySchema = TaskIdSchema;
const text = (max: number) => z.string().min(1).max(max).refine(s => s.trim().length > 0);
export const TaskSchema = z.strictObject({
  id: TaskIdSchema,
  title: text(120),
  description: text(500),
  expectedOutcome: text(300),
  dependencies: z.array(TaskDependencySchema),
  requiredCapabilities: z.array(z.string().min(1).max(64)).max(32),
});
export const PlanSchema = z.strictObject({ tasks: z.array(TaskSchema) });

export const TaskStatusSchema = z.enum([
  'pending', 'ready', 'running', 'completed', 'failed', 'blocked', 'skipped', 'cancelled',
]);
export const TaskResultSchema = z.discriminatedUnion('success', [
  z.strictObject({ success: z.literal(true), output: z.json() }),
  z.strictObject({ success: z.literal(false), error: text(500) }),
]);

export const PlanningConfigSchema = z.strictObject({
  maxTasks: z.int().positive().max(1000).default(8),
  maxAttempts: z.int().positive().max(10).default(3),
  maxDurationMs: z.int().positive().max(2_147_483_647).default(300_000),
  maxDependenciesPerTask: z.int().nonnegative().max(999).default(4),
});
export const PlanningRequestSchema = z.strictObject({
  objective: text(8000),
  signal: z.instanceof(AbortSignal).optional(),
});

export const PlanValidationErrorSchema = z.strictObject({
  code: z.enum(['EMPTY_PLAN', 'DUPLICATE_TASK_ID', 'MISSING_DEPENDENCY', 'SELF_DEPENDENCY',
    'DUPLICATE_DEPENDENCY', 'CIRCULAR_DEPENDENCY', 'MAX_TASKS_EXCEEDED',
    'MAX_DEPENDENCIES_EXCEEDED', 'UNAVAILABLE_CAPABILITY', 'INVALID_PLAN_STRUCTURE']),
  message: z.string(),
  taskId: TaskIdSchema.optional(),
  dependencyId: TaskIdSchema.optional(),
});

const count = z.int().nonnegative();
export const PlanningMetricsSchema = z.strictObject({
  context: z.array(ContextMetricsSchema).optional(),
  attempts: count, inferenceCalls: count, validationFailures: count, generatedTasks: count,
  inputTokens: count.optional(), outputTokens: count.optional(), totalTokens: count.optional(),
  usageComplete: z.boolean(),
  inferenceLatencyMs: z.number().nonnegative(),
  totalPlanningDurationMs: z.number().nonnegative(),
});
const common = { objective: z.string(), metrics: PlanningMetricsSchema };
export const PlanningResultSchema = z.discriminatedUnion('success', [
  z.strictObject({ ...common, success: z.literal(true), plan: PlanSchema, executionOrder: z.array(TaskIdSchema) }),
  z.strictObject({ ...common, success: z.literal(false), error: z.union([
    PlanValidationErrorSchema,
    z.strictObject({ code: z.enum(['CANCELLED', 'TIMEOUT', 'PROVIDER_ERROR', 'CONTEXT_OVERFLOW', 'INVALID_CONTEXT']), message: z.string() }),
  ]) }),
]);
