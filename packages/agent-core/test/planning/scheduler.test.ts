import { expect, it } from 'vitest';
import { TaskScheduler } from '../../src/index.ts';
import { diamond, valid } from './fixtures.ts';

function setup() { return new TaskScheduler(diamond, new Set()); }

it('requires successful completion of every prerequisite', () => {
  const scheduler = setup();
  expect(scheduler.getReadyTasks().map(t => t.id)).toEqual(['T1', 'T5']);
  expect(scheduler.getPendingTasks()).toHaveLength(3);
  expect(() => scheduler.startTask('T4')).toThrow();
  for (const id of ['T1', 'T2', 'T3']) {
    scheduler.startTask(id);
    expect(scheduler.getTaskState('T4').status).toBe('pending');
    scheduler.completeTask(id, { simulated: true });
  }
  expect(scheduler.getTaskState('T4').status).toBe('ready');
  expect(() => scheduler.startTask('T1')).toThrow();
});

it.each(['failed', 'skipped', 'cancelled'])('blocks all descendants of a %s task', status => {
  const scheduler = setup();
  if (status === 'failed') {
    scheduler.startTask('T1');
    scheduler.failTask('T1', 'simulated');
  } else if (status === 'skipped') scheduler.skipTask('T1');
  else scheduler.cancelTask('T1');
  expect(scheduler.getBlockedTasks().map(t => t.id)).toEqual(['T2', 'T3', 'T4']);
  expect(scheduler.getReadyTasks().map(t => t.id)).toEqual(['T5']);
  expect(() => scheduler.startTask('T2')).toThrow();
});

it('rejects unauthorized plans and illegal transitions', () => {
  expect(() => new TaskScheduler(valid, new Set())).toThrow('UNAVAILABLE_CAPABILITY');
  const scheduler = setup();
  expect(() => scheduler.startTask('T99')).toThrow();
  expect(() => scheduler.completeTask('T1', {})).toThrow();
  scheduler.startTask('T1');
  expect(() => scheduler.completeTask('T1', 1n)).toThrow();
  expect(scheduler.getTaskState('T1').status).toBe('running');
  scheduler.cancelTask('T1');
  expect(() => scheduler.failTask('T1', 'error')).toThrow();
});

it('isolates input, returned state and execution order', () => {
  const plan = structuredClone(diamond);
  const scheduler = new TaskScheduler(plan, new Set());
  plan.tasks[1]!.dependencies.length = 0;
  scheduler.snapshot()[0]!.status = 'completed';
  scheduler.getExecutionOrder().pop();
  scheduler.getReadyTasks()[0]!.title = 'changed';
  expect(scheduler.getReadyTasks()[0]?.title).toBe('T1');
  expect(scheduler.getExecutionOrder()).toHaveLength(5);
  expect(scheduler.getTaskState('T2').status).toBe('pending');
});
