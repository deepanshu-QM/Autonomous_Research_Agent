import { FallbackPolicy } from './schemas.ts';
import { classify } from './faults.ts';
export interface Capability {
  tools: boolean;
  structured: boolean;
  window: number;
}
export class FallbackManager<T> {
  private policy: FallbackPolicy;
  constructor(
    private alternative: T,
    policy: FallbackPolicy,
  ) {
    this.policy = FallbackPolicy.parse(policy);
  }
  select(error: unknown, needs: Capability) {
    const f = classify(error),
      p = this.policy;
    if (
      !p.approved ||
      !(f.outage || f.category === 'open') ||
      needs.window > p.window ||
      (needs.tools && !p.tools) ||
      (needs.structured && !p.structured)
    )
      throw error;
    return this.alternative;
  }
}
