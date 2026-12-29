import { TaskResultSchema } from './schemas.ts';
import { validatePlan } from './validator.ts';
import type { Plan, PlanningConfig, Task, TaskId, TaskRuntimeState, TaskStatus } from './types.ts';

export class TaskScheduler {
  private readonly tasks = new Map<TaskId, Task>();
  private readonly states = new Map<TaskId, TaskRuntimeState>();
  private readonly order: TaskId[];

  constructor(plan: Plan, allowed: ReadonlySet<string>, config: Partial<PlanningConfig> = {}) {
    const checked = validatePlan(plan, allowed, config);
    if (!checked.success) throw new Error(checked.error.code);
    this.order = checked.executionOrder;
    for (const task of checked.plan.tasks) {
      this.tasks.set(task.id, task);
      this.states.set(task.id, { taskId: task.id, status: 'pending' });
    }
    this.refresh();
  }

  private state(id: TaskId) {
    const state = this.states.get(id);
    if (!state) throw new Error(`Unknown task: ${id}`);
    return state;
  }

  // A single topological pass propagates blocked states through every descendant.
  private refresh() {
    for (const id of this.order) {
      const state = this.state(id);
      if (state.status !== 'pending') continue;
      const parents = this.tasks.get(id)!.dependencies.map(parent => this.state(parent).status);
      if (parents.some(status => ['failed', 'blocked', 'skipped', 'cancelled'].includes(status))) {
        state.status = 'blocked';
      } else if (parents.every(status => status === 'completed')) {
        state.status = 'ready';
      }
    }
  }

  private select(status: TaskStatus) {
    return this.order.filter(id => this.state(id).status === status).map(id => structuredClone(this.tasks.get(id)!));
  }

  getReadyTasks() { return this.select('ready'); }
  getPendingTasks() { return this.select('pending'); }
  getBlockedTasks() { return this.select('blocked'); }
  getExecutionOrder() { return [...this.order]; }
  getTaskState(id: TaskId) { return structuredClone(this.state(id)); }
  snapshot() { return this.order.map(id => this.getTaskState(id)); }

  private transition(id: TaskId, from: TaskStatus[], next: TaskStatus, result?: unknown) {
    const state = this.state(id);
    if (!from.includes(state.status)) throw new Error(`Invalid transition: ${id} ${state.status} -> ${next}`);
    if (result !== undefined) state.result = TaskResultSchema.parse(result);
    state.status = next;
    this.refresh();
  }

  startTask(id: TaskId) { this.transition(id, ['ready'], 'running'); }
  completeTask(id: TaskId, output: unknown) {
    this.transition(id, ['running'], 'completed', { success: true, output });
  }
  failTask(id: TaskId, error: string) {
    this.transition(id, ['running'], 'failed', { success: false, error });
  }
  skipTask(id: TaskId) { this.transition(id, ['pending', 'ready'], 'skipped'); }
  cancelTask(id: TaskId) { this.transition(id, ['pending', 'ready', 'running'], 'cancelled'); }
}
