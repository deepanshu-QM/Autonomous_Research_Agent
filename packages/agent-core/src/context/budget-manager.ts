import type { ModelContextProfile, ContextBudget } from './types.ts';
import { ModelContextProfileSchema } from './schemas.ts';

export class ContextBudgetManager {
  calculate(profile: ModelContextProfile): ContextBudget {
    const p = ModelContextProfileSchema.parse(profile);
    return { capacity: p.contextWindow, reserve: p.reservedOutputTokens, margin: p.safetyMargin,
      available: p.contextWindow - p.reservedOutputTokens - p.safetyMargin, overhead: p.overhead };
  }
}
