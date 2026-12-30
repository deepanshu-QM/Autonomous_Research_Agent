import { pgTable, uuid, text, integer, jsonb, timestamp, index, primaryKey, foreignKey, unique, pgEnum } from 'drizzle-orm/pg-core';

export const lifecycle = pgEnum('run_status', ['pending', 'running', 'interrupted', 'completed',
  'partially_completed', 'failed', 'cancelled', 'budget_exhausted', 'recovery_required']);
const created = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull();
export const runs = pgTable('objective_runs', {
  id: uuid().primaryKey(), objective: text().notNull(), status: lifecycle().notNull(),
  version: integer().notNull().default(0), owner: uuid(), lease: timestamp({ withTimezone: true }),
  head: jsonb().notNull(), created: created(), updated: timestamp({ withTimezone: true }).defaultNow().notNull(),
}, t => [index('run_queue').on(t.status, t.lease), index('recent_runs').on(t.updated)]);

const runId = () => uuid('run_id').notNull().references(() => runs.id);
const revisionKey = () => ({ runId: runId(), revision: integer().notNull() });
export const plans = pgTable('plan_revisions', {
  ...revisionKey(), plan: jsonb().notNull(), created: created(),
}, t => [primaryKey({ columns: [t.runId, t.revision] })]);

const taskKey = () => ({ ...revisionKey(), task: text().notNull() });
export const tasks = pgTable('tasks', {
  ...taskKey(), definition: jsonb().notNull(), status: text().notNull(), result: jsonb(), created: created(),
}, t => [primaryKey({ columns: [t.runId, t.revision, t.task] }),
  foreignKey({ columns: [t.runId, t.revision], foreignColumns: [plans.runId, plans.revision] })]);
const taskColumns = [tasks.runId, tasks.revision, tasks.task] as const;
export const dependencies = pgTable('task_dependencies', {
  ...taskKey(), parent: text().notNull(), created: created(),
}, t => [primaryKey({ columns: [t.runId, t.revision, t.task, t.parent] }),
  foreignKey({ columns: [t.runId, t.revision, t.task], foreignColumns: [...taskColumns] }),
  foreignKey({ columns: [t.runId, t.revision, t.parent], foreignColumns: [...taskColumns] })]);

export const attempts = pgTable('task_attempts', {
  ...taskKey(), key: text().primaryKey(), ordinal: integer().notNull(), payload: jsonb().notNull(), created: created(),
}, t => [unique().on(t.runId, t.ordinal),
  foreignKey({ columns: [t.runId, t.revision, t.task], foreignColumns: [...taskColumns] })]);
const sequence = () => ({ runId: runId(), seq: integer().notNull(), payload: jsonb().notNull(), created: created() });
export const messages = pgTable('agent_messages', {
  ...sequence(), attempt: text().notNull().references(() => attempts.key),
}, t => [primaryKey({ columns: [t.runId, t.seq] })]);
export const operations = pgTable('tool_executions', {
  key: text().primaryKey(), attempt: text().notNull().references(() => attempts.key),
  status: text().notNull(), payload: jsonb().notNull(), created: created(),
}, t => [index('attempt_operations').on(t.attempt)]);
export const events = pgTable('execution_events', sequence(), t => [primaryKey({ columns: [t.runId, t.seq] })]);
export const checkpoints = pgTable('checkpoints', sequence(), t => [primaryKey({ columns: [t.runId, t.seq] })]);

export const summaries = pgTable('context_summaries', {
  id: uuid().primaryKey(), runId: runId(), scope: text().notNull(), version: integer().notNull(),
  model: text().notNull(), refs: jsonb().notNull(), payload: jsonb().notNull(), created: created(),
}, t => [index('run_summary_scope').on(t.runId, t.scope)]);
