import { SecurityContext, SecurityPolicy, PolicyDecision, type RiskLevel } from './schemas.ts';
export interface Operation {
  tool: string;
  operation: string;
  risk: RiskLevel;
  permissions: readonly string[];
  enabled: boolean;
  args: unknown;
}
export class PolicyEngine {
  readonly #policy: SecurityPolicy;
  constructor(policy: SecurityPolicy) {
    this.#policy = SecurityPolicy.parse(policy);
  }
  get version() {
    return this.#policy.version;
  }
  decide(context: SecurityContext, op: Operation): PolicyDecision {
    const decide = (effect: PolicyDecision['effect'], reason: string) =>
      PolicyDecision.parse({ effect, reason, version: this.version });
    const deny = (reason: string) => decide('deny', reason);
    const parsed = SecurityContext.safeParse(context);
    if (!parsed.success || !op.enabled) return deny('invalid_context_or_disabled');
    const { principal, resource, capabilities, remaining } = parsed.data;
    if (resource.owner !== principal.id || resource.workspace !== principal.workspace) return deny('scope');
    if (!remaining) return deny('budget');
    if (!op.permissions.length || !op.permissions.every((p) => capabilities.includes(p)))
      return deny('capability');
    const bytes = Buffer.byteLength(JSON.stringify(op.args) ?? '');
    const rules = this.#policy.rules.filter(
      (r) =>
        r.tool === op.tool &&
        (!r.role || principal.roles.includes(r.role)) &&
        (!r.operation || r.operation === op.operation) &&
        (!r.target || r.target === resource.target) &&
        (!r.risk || r.risk === op.risk),
    );
    if (rules.some((r) => r.effect === 'deny')) return deny('explicit_deny');
    if (!rules.length) return deny('no_grant');
    if (bytes > 131072 || rules.some((r) => r.maxBytes !== undefined && bytes > r.maxBytes))
      return deny('size');
    if (!['compute', 'read'].includes(op.risk) || rules.some((r) => r.effect === 'require_approval'))
      return decide('require_approval', 'review');
    return decide('allow', 'authorized');
  }
}
