import { pgTable, uuid, text, jsonb, index, unique, timestamp } from 'drizzle-orm/pg-core';
import type { ApprovalRequest, AuditRecord } from '@research/security';
import { runs } from './schema.ts';
export const approvals = pgTable(
  'security_approvals',
  {
    id: uuid().primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id),
    key: text().notNull(),
    record: jsonb().$type<ApprovalRequest>().notNull(),
    expires: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [unique('approval_operation').on(t.runId, t.key), index('approval_expiry').on(t.expires)],
);
export const auditLog = pgTable(
  'security_audit',
  {
    id: uuid().primaryKey(),
    runId: uuid('run_id').notNull(),
    record: jsonb().$type<AuditRecord>().notNull(),
    created: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('security_history').on(t.runId, t.created)],
);
