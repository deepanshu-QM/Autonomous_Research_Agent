import { PlanSchema, PlanningConfigSchema } from './schemas.ts';
import { topologicalOrder } from './graph.ts';
import type { Plan, PlanningConfig, PlanValidationError, TaskId } from './types.ts';

type Validation = { success: true; plan: Plan; executionOrder: TaskId[] }
  | { success: false; error: PlanValidationError };

function reject(code: PlanValidationError['code'], message: string, taskId?: TaskId, dependencyId?: TaskId): Validation {
  return { success: false, error: { code, message, taskId, dependencyId } };
}

export function validatePlan(value: unknown, allowed: ReadonlySet<string>, limits: Partial<PlanningConfig> = {}): Validation {
  const config = PlanningConfigSchema.parse(limits);
  const parsed = PlanSchema.safeParse(value);
  if (!parsed.success) return reject('INVALID_PLAN_STRUCTURE', 'Use the exact task schema and nonempty fields.');
  const { tasks } = parsed.data;
  if (!tasks.length) return reject('EMPTY_PLAN', 'Provide at least one task.');
  if (tasks.length > config.maxTasks) return reject('MAX_TASKS_EXCEEDED', 'Reduce the number of tasks.');

  // Collect every ID first so forward references are legal.
  const ids = new Set<TaskId>();
  for (const { id } of tasks) {
    if (ids.has(id)) return reject('DUPLICATE_TASK_ID', 'Use unique task IDs.', id);
    ids.add(id);
  }
  for (const { id, dependencies, requiredCapabilities } of tasks) {
    if (dependencies.length > config.maxDependenciesPerTask) {
      return reject('MAX_DEPENDENCIES_EXCEEDED', 'Reduce prerequisites per task.', id);
    }
    if (requiredCapabilities.some(name => !allowed.has(name))) {
      return reject('UNAVAILABLE_CAPABILITY', 'Use only the listed tool names.', id);
    }
    const seen = new Set<TaskId>();
    for (const parent of dependencies) {
      if (parent === id) return reject('SELF_DEPENDENCY', 'Remove self-dependencies.', id, parent);
      if (!ids.has(parent)) return reject('MISSING_DEPENDENCY', 'Reference only existing IDs.', id, parent);
      if (seen.has(parent)) return reject('DUPLICATE_DEPENDENCY', 'List each prerequisite once.', id, parent);
      seen.add(parent);
    }
  }
  const executionOrder = topologicalOrder(tasks);
  if (!executionOrder) return reject('CIRCULAR_DEPENDENCY', 'Break dependency cycles.');
  return { success: true, plan: parsed.data, executionOrder };
}
