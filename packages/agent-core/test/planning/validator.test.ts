import { expect, it } from 'vitest';
import { validatePlan } from '../../src/index.ts';
import { task, valid } from './fixtures.ts';

it.each([
  [[], 'EMPTY_PLAN'],
  [[task('T1'), task('T1')], 'DUPLICATE_TASK_ID'],
  [[task('T1', ['T2'])], 'MISSING_DEPENDENCY'],
  [[task('T1', ['T1'])], 'SELF_DEPENDENCY'],
  [[task('T2', ['T1', 'T1']), task('T1')], 'DUPLICATE_DEPENDENCY'],
  [[task('T1', ['T2']), task('T2', ['T1'])], 'CIRCULAR_DEPENDENCY'],
  [[task('T1', [], ['web_search'])], 'UNAVAILABLE_CAPABILITY'],
  [[{ ...task('T1'), status: 'completed' }], 'INVALID_PLAN_STRUCTURE'],
  [[{ ...task('T1'), permissions: ['admin'] }], 'INVALID_PLAN_STRUCTURE'],
  [[{ ...task('T1'), title: ' ' }], 'INVALID_PLAN_STRUCTURE'],
  [[task('bad')], 'INVALID_PLAN_STRUCTURE'],
] as const)('rejects invalid task lists %j', (tasks, code) => {
  expect(validatePlan({ tasks }, new Set())).toMatchObject({ success: false, error: { code } });
});

it('checks capabilities against a trusted allowlist', () => {
  expect(validatePlan(valid, new Set()).success).toBe(false);
  expect(validatePlan(valid, new Set(['calculator'])).success).toBe(true);
});

it('enforces task and dependency limits', () => {
  const plan = { tasks: [task('T1'), task('T2', ['T1'])] };
  expect(validatePlan(plan, new Set(), { maxTasks: 1 })).toMatchObject({ error: { code: 'MAX_TASKS_EXCEEDED' } });
  expect(validatePlan(plan, new Set(), { maxDependenciesPerTask: 0 }))
    .toMatchObject({ error: { code: 'MAX_DEPENDENCIES_EXCEEDED' } });
});
