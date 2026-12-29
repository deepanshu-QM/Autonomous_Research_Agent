import type { z } from 'zod';
import type * as s from './schemas.ts';

export type Plan = z.infer<typeof s.PlanSchema>;
export type Task = z.infer<typeof s.TaskSchema>;
export type TaskId = z.infer<typeof s.TaskIdSchema>;
export type TaskDependency = z.infer<typeof s.TaskDependencySchema>;
export type TaskResult = z.infer<typeof s.TaskResultSchema>;
export type TaskStatus = z.infer<typeof s.TaskStatusSchema>;
export type PlanningConfig = z.infer<typeof s.PlanningConfigSchema>;
export type PlanningRequest = z.infer<typeof s.PlanningRequestSchema>;
export type PlanningMetrics = z.infer<typeof s.PlanningMetricsSchema>;
export type PlanningResult = z.infer<typeof s.PlanningResultSchema>;
export type PlanValidationError = z.infer<typeof s.PlanValidationErrorSchema>;

export interface TaskRuntimeState {
  taskId: TaskId;
  status: TaskStatus;
  result?: TaskResult;
}
