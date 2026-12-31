import { AsyncLocalStorage } from 'node:async_hooks';
import { activeReliability, observe } from '@research/reliability';
import { AuditRecord, SecurityContext, type SecurityEvent } from './schemas.ts';
import { PolicyEngine, type Operation } from './policy.ts';
import type { ApprovalManager } from './approvals.ts';
import { InputGuardrail, hasSecret } from './guardrails.ts';

export interface SecuritySession {
  context: SecurityContext;
  policy: PolicyEngine;
  approvals?: ApprovalManager;
  audit: (row: AuditRecord) => Promise<void>;
  allowLocalFallback?: boolean;
}
const storage = new AsyncLocalStorage<SecuritySession>();
export const currentSecurity = () => storage.getStore();
export function withSecurity<T>(session: SecuritySession, fn: () => Promise<T>) {
  return storage.run({ ...session, context: SecurityContext.parse(session.context) }, fn);
}
export function securityBinding() {
  const s = currentSecurity();
  return s && JSON.stringify([s.context.principal, s.context.resource, s.policy.version]);
}
export async function audit(event: SecurityEvent) {
  const s = currentSecurity();
  const denied = event.decision === 'deny' || event.kind === 'denied';
  const rt = activeReliability();
  const start = performance.now();
  rt?.event('security', denied ? 'rejected' : 'success');
  if (!s) {
    rt?.metrics('security').record(performance.now() - start, denied ? 'authorization' : undefined);
    return;
  }
  const { runId, principal } = s.context;
  const row = AuditRecord.parse({
    ...event,
    id: crypto.randomUUID(),
    at: Date.now(),
    runId,
    principal: principal.id,
    workspace: principal.workspace,
    version: s.policy.version,
  });
  await observe(
    'security',
    async () => {
      await s.audit(row);
      return denied ? { success: false, error: { code: 'PERMISSION_DENIED' } } : { success: true };
    },
    { objectiveId: runId },
  );
}
export async function guardInput(input: string) {
  const check = new InputGuardrail().inspect(input);
  if (check.action !== 'continue') {
    await audit({ kind: 'input', reason: check.threat, decision: 'deny' });
    throw Error('Unsafe input rejected');
  }
}
export async function authorize(op: Operation, grants: ReadonlySet<string>, key?: string) {
  const session = currentSecurity();
  if (hasSecret(op.args) || !op.permissions.every((p) => grants.has(p))) {
    await audit({ kind: 'denied', reason: 'permission_or_secret', tool: op.tool, decision: 'deny' });
    return false;
  }
  // Legacy direct callers provide explicit trusted grants for local computation.
  const principal = { id: 'local', workspace: 'local', roles: [] };
  const context = session?.context ?? {
    principal,
    resource: { owner: 'local', workspace: 'local', target: op.tool },
    capabilities: [...grants],
    remaining: 1,
    runId: crypto.randomUUID(),
  };
  const policy =
    session?.policy ?? new PolicyEngine({ version: 1, rules: [{ tool: op.tool, effect: 'allow' }] });
  const result = policy.decide(context, op);
  await audit({ kind: 'policy', reason: result.reason, tool: op.tool, decision: result.effect });
  if (result.effect === 'deny') return false;
  if (result.effect === 'require_approval') {
    if (!session?.approvals || !key) return false;
    if (
      !(await session.approvals.authorize({
        runId: context.runId,
        principal: context.principal,
        resource: context.resource,
        operation: op.operation,
        key,
        tool: op.tool,
        args: JSON.parse(JSON.stringify(op.args)) as import('./schemas.ts').Binding['args'],
        risk: op.risk,
        version: policy.version,
      }))
    )
      return false;
  }
  if (policy.decide(context, op).effect !== result.effect) return false;
  context.remaining--;
  return true;
}

// Scoped model traffic is local, even when the selected fallback claims locality.
export function requireLocalDestination(endpoint: string) {
  const url = new URL(endpoint);
  if (
    currentSecurity() &&
    (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password)
  )
    throw Error('External model destination denied');
}

export async function processUntrusted<T>(
  input: string,
  mode: import('./guardrails.ts').Handling,
  accept: (content: string) => Promise<T>,
  hold: (action: 'quarantine' | 'review') => Promise<T>,
) {
  const result = new InputGuardrail(mode).inspect(input);
  if (result.action === 'continue') return accept(input);
  await audit({
    kind: 'input',
    reason: result.threat,
    decision: result.action === 'review' ? 'require_approval' : 'deny',
  });
  if (result.action === 'redact') return accept('[redacted]');
  if (result.action === 'quarantine' || result.action === 'review') return hold(result.action);
  const s = currentSecurity();
  if (result.restricted && s) {
    return withSecurity(
      { ...s, allowLocalFallback: false, context: { ...s.context, capabilities: [], remaining: 0 } },
      () => accept(input),
    );
  }
  throw Error('Unsafe input rejected');
}
