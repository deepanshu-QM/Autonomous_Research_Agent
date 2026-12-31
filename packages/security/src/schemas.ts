import { z } from 'zod';
const id = z.string().regex(/^[a-zA-Z0-9_.:/-]{1,160}$/);
export const Permission = id,
  Capability = id;
export const ResourceScope = z.strictObject({ owner: id, workspace: id, target: id });
export const SecurityPrincipal = z.strictObject({ id, workspace: id, roles: z.array(id) });
export const SecurityContext = z.strictObject({
  principal: SecurityPrincipal,
  capabilities: z.array(Capability),
  remaining: z.int().nonnegative(),
  resource: ResourceScope,
  runId: z.uuid(),
});
export const RiskLevel = z.enum(['compute', 'read', 'sensitive', 'write', 'external']);
const effect = z.enum(['allow', 'deny', 'require_approval']);
export const PolicyRule = z.strictObject({
  tool: id,
  effect,
  role: id.optional(),
  operation: id.optional(),
  target: id.optional(),
  risk: RiskLevel.optional(),
  maxBytes: z.int().positive().optional(),
});
export const SecurityPolicy = z.strictObject({ version: z.int().positive(), rules: z.array(PolicyRule) });
export const PolicyDecision = z.strictObject({ effect, reason: id, version: z.int().positive() });
export const ThreatClassification = z.enum([
  'override',
  'privilege',
  'configuration',
  'credential',
  'instruction',
  'clean',
]);
export const CredentialReference = z.strictObject({ name: id, tool: id });
export const SandboxConfig = z.strictObject({
  timeoutMs: z.int().min(100).max(10000).default(3000),
  memoryMb: z.int().min(32).max(128).default(64),
  pids: z.int().min(8).max(32).default(16),
});
export const SecurityEvent = z.strictObject({
  kind: z.enum([
    'policy',
    'denied',
    'input',
    'observation',
    'quarantine',
    'approval',
    'sandbox',
    'credential',
    'sensitive',
  ]),
  reason: id,
  tool: id.optional(),
  decision: effect.optional(),
});
export const AuditRecord = SecurityEvent.extend({
  approvalId: z.uuid().optional(),
  waitMs: z.int().nonnegative().optional(),
  id: z.uuid(),
  at: z.int(),
  runId: z.uuid(),
  principal: id,
  workspace: id,
  version: z.int().positive(),
});
export const Binding = z.strictObject({
  runId: z.uuid(),
  principal: SecurityPrincipal,
  resource: ResourceScope,
  operation: id,
  key: id,
  tool: id,
  args: z.json(),
  risk: RiskLevel,
  version: z.int().positive(),
});
export const ApprovalRequest = Binding.extend({
  id: z.uuid(),
  created: z.int(),
  expires: z.int(),
  status: z.enum(['pending', 'approved', 'rejected', 'expired', 'consumed', 'cancelled']),
  reviewer: id.optional(),
});
export const ApprovalDecision = z.strictObject({
  id: z.uuid(),
  action: z.enum(['approved', 'rejected', 'cancelled']),
});
export type Permission = z.infer<typeof Permission>;
export type Capability = z.infer<typeof Capability>;
export type ResourceScope = z.infer<typeof ResourceScope>;
export type SecurityPrincipal = z.infer<typeof SecurityPrincipal>;
export type SecurityContext = z.infer<typeof SecurityContext>;
export type RiskLevel = z.infer<typeof RiskLevel>;
export type PolicyRule = z.infer<typeof PolicyRule>;
export type SecurityPolicy = z.infer<typeof SecurityPolicy>;
export type PolicyDecision = z.infer<typeof PolicyDecision>;
export type ThreatClassification = z.infer<typeof ThreatClassification>;
export type CredentialReference = z.infer<typeof CredentialReference>;
export type SandboxConfig = z.infer<typeof SandboxConfig>;
export type SecurityEvent = z.infer<typeof SecurityEvent>;
export type AuditRecord = z.infer<typeof AuditRecord>;
export type Binding = z.infer<typeof Binding>;
export type ApprovalRequest = z.infer<typeof ApprovalRequest>;
export type ApprovalDecision = z.infer<typeof ApprovalDecision>;
