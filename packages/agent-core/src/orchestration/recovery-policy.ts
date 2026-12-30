import type { RecoveryDecision } from './types.ts';
import type { ObjectiveBudget } from './budget.ts';

export class RecoveryPolicy {
  decide(budget: ObjectiveBudget, attempt: number, unsafe: boolean): RecoveryDecision {
    const left = budget.check();
    if (unsafe || !left.taskAttempts) return 'stop';
    if (attempt < budget.limits.attemptsPerTask) return 'retry';
    if (left.revisions && left.planningCalls) return 'replan';
    return 'stop';
  }
}
