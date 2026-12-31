import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { ApprovalRequest, AuditRecord, type ApprovalStore } from '@research/security';
import { approvals, auditLog } from './security-schema.ts';
import type { connect } from './client.ts';
type DB = ReturnType<typeof connect>['db'];
function event(row: ApprovalRequest) {
  const record = AuditRecord.parse({
    id: crypto.randomUUID(),
    approvalId: row.id,
    waitMs: Math.max(0, Date.now() - row.created),
    runId: row.runId,
    principal: row.status === 'approved' || row.status === 'rejected' ? row.reviewer : row.principal.id,
    workspace: row.principal.workspace,
    at: Date.now(),
    version: row.version,
    kind: 'approval',
    reason: row.status,
    tool: row.tool,
  });
  return { id: record.id, runId: record.runId, record };
}
export class SecurityRepository implements ApprovalStore {
  constructor(private db: Pick<DB,'select'|'transaction'|'insert'>) {}
  async append(input: AuditRecord) {
    const record = AuditRecord.parse(input);
    await this.db.insert(auditLog).values({ id: record.id, runId: record.runId, record });
  }
  async history(runId: string) {
    return (
      await this.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.runId, runId))
        .orderBy(desc(auditLog.created))
        .limit(100)
    ).map((x) => AuditRecord.parse(x.record));
  }
  async insert(input: ApprovalRequest) {
    const record = ApprovalRequest.parse(input);
    const { id, runId, key } = record;
    return this.db.transaction(async (tx) => {
      const [added] = await tx
        .insert(approvals)
        .values({ id, runId, key, record, expires: new Date(record.expires) })
        .onConflictDoNothing({ target: [approvals.runId, approvals.key] })
        .returning();
      if (added) {
        await tx.insert(auditLog).values(event(record));
        return record;
      }
      const [existing] = await tx
        .select()
        .from(approvals)
        .where(and(eq(approvals.runId, runId), eq(approvals.key, key)));
      return ApprovalRequest.parse(existing?.record);
    });
  }
  async find(id: string) {
    const [row] = await this.db.select().from(approvals).where(eq(approvals.id, id));
    return row && ApprovalRequest.parse(row.record);
  }
  async list(runId: string) {
    return (await this.db.select().from(approvals).where(eq(approvals.runId, runId))).map((x) =>
      ApprovalRequest.parse(x.record),
    );
  }
  async transition(before: ApprovalRequest, after: ApprovalRequest) {
    return this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(approvals)
        .set({ record: ApprovalRequest.parse(after) })
        .where(
          and(
            eq(approvals.id, before.id),
            eq(approvals.record, before),
            after.status === 'expired' ? undefined : gt(approvals.expires, sql`clock_timestamp()`),
          ),
        )
        .returning({ id: approvals.id });
      if (!updated) return false;
      await tx.insert(auditLog).values(event(after));
      return true;
    });
  }
}
