import type { ExecutionBudget } from './types.ts';

export const defaultBudget: ExecutionBudget = Object.freeze({
  maxIterations: 8,
  maxLLMCalls: 8,
  maxToolCalls: 10,
  maxTokens: 12_000,
  maxDurationMs: 600_000,
  maxConsecutiveFailures: 3,
});

export function resolveBudget(overrides: Partial<ExecutionBudget> = {}): ExecutionBudget {
  const budget = { ...defaultBudget, ...overrides };
  for (const [key, value] of Object.entries(budget)) {
    if (!Object.hasOwn(defaultBudget, key) || !Number.isSafeInteger(value) ||
        value < (key === 'maxToolCalls' ? 0 : 1)) {
      throw new RangeError(`Invalid execution budget: ${key}`);
    }
  }
  if (budget.maxDurationMs > 2_147_483_647) throw new RangeError('Deadline exceeds timer range');
  return Object.freeze(budget);
}
