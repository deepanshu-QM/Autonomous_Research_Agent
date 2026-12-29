import type { Task, TaskId } from './types.ts';

// Only construct after checking IDs and edges. Edges point from prerequisite to dependent.
export function topologicalOrder(tasks: readonly Task[]): TaskId[] | undefined {
  const children = new Map<TaskId, TaskId[]>();
  const remaining = new Map<TaskId, number>();
  const queue: TaskId[] = [];
  for (const task of tasks) {
    children.set(task.id, []);
    remaining.set(task.id, task.dependencies.length);
    if (task.dependencies.length === 0) queue.push(task.id);
  }
  for (const task of tasks) {
    for (const parent of task.dependencies) children.get(parent)!.push(task.id);
  }

  // The processed prefix doubles as the sorted output.
  for (let head = 0; head < queue.length; head++) {
    for (const child of children.get(queue[head]!)!) {
      const left = remaining.get(child)! - 1;
      remaining.set(child, left);
      if (left === 0) queue.push(child);
    }
  }
  return queue.length === tasks.length ? queue : undefined;
}
