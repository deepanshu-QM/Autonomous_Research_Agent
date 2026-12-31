import { jobs } from './queue-schema.ts';
import { databaseCall } from './reliable.ts';
import { checkCurrentDeadline } from '@research/reliability';
import { and, desc, eq, gt, inArray, lte, or, sql } from 'drizzle-orm';
import { leaseMs, stale, type Claim, type RunRepository, type RunStatus, type Snapshot } from '@research/agent-core';
import { summaries, runs, tasks, plans, dependencies, attempts, messages, operations, events, checkpoints } from './schema.ts';
import type { connect } from './client.ts';

type Database = ReturnType<typeof connect>['db'];
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
const now = sql`clock_timestamp()`;
const expiry = sql`clock_timestamp() + ${leaseMs} * interval '1 millisecond'`;
const header = { id: runs.id, objective: runs.objective, version: runs.version,
  status: sql<RunStatus>`case when ${runs.status} = 'running' and ${runs.lease} <= clock_timestamp()
    then 'interrupted' else ${runs.status} end` };
const held = (id: string, owner: string) => and(eq(runs.id, id), eq(runs.owner, owner), gt(runs.lease, now));
const locked = (c: Claim) => and(held(c.id, c.owner), eq(runs.version, c.version));

// Update relational views inside the same transaction as the versioned recovery image.
async function project(tx: Transaction, data: Snapshot) {
  const { run, attempts: history } = data;
  const runId = run.id;
  const revision = run.revisions.length;
  const current = run.execution;
  if (current) {
    await tx.insert(plans).values({ runId, revision, plan: current.plan }).onConflictDoNothing();
    for (const definition of current.plan.tasks) {
      const state = current.states.find(s => s.taskId === definition.id)!;
      const fields = { status: state.status, result: state.result ?? null };
      await tx.insert(tasks).values({ runId, revision, task: definition.id, definition, ...fields })
        .onConflictDoUpdate({ target: [tasks.runId, tasks.revision, tasks.task], set: fields });
    }
    const edges = current.plan.tasks.flatMap(t => t.dependencies.map(parent => ({ runId, revision, task: t.id, parent })));
    if (edges.length) await tx.insert(dependencies).values(edges).onConflictDoNothing();
  }
  for (const [ordinal, entry] of history.entries()) {
    const { task, key, revision } = entry;
    const evaluation = run.attempts.find(a => a.taskId === task && a.revision === revision && a.attempt === entry.attempt);
    const payload = { ...entry, evaluation };
    await tx.insert(attempts).values({ runId, revision, task, key, ordinal, payload })
      .onConflictDoUpdate({ target: attempts.key, set: { payload } });
    for (const op of entry.operations) {
      await tx.insert(operations).values({ key: op.key, attempt: key, status: op.status, payload: op })
        .onConflictDoUpdate({ target: operations.key, set: { status: op.status, payload: op } });
    }
  }
  if (data.summaries.length) await tx.insert(summaries).values(data.summaries.map(payload => ({
    id: payload.id, runId, scope: payload.scope, version: payload.version, model: payload.model,
    refs: payload.refs, payload, created: new Date(payload.createdAt),
  }))).onConflictDoNothing();
  if (data.messages.length) await tx.insert(messages).values(data.messages.map((m, seq) =>
    ({ runId, seq, attempt: m.attempt, payload: m.message }))).onConflictDoNothing();
  if (run.events.length) await tx.insert(events).values(run.events.map((payload, seq) =>
    ({ runId, seq, payload }))).onConflictDoNothing();
}

export class PostgresRepository implements RunRepository {
  constructor(private db: Pick<Database,'select'|'update'|'transaction'>,private queued=false) {}

  async create(data: Snapshot) {
    return databaseCall('write',async()=>{
      const { id, objective } = data.run;
      await this.db.transaction(async tx => {
        await tx.insert(runs).values({ id, objective, status: 'pending', head: data });
        await tx.insert(checkpoints).values({ runId: id, seq: 0, payload: data });
        checkCurrentDeadline();
      });
    });
  }
  async list() {
    return databaseCall('read',async()=>{
      return this.db.select(header).from(runs).orderBy(desc(runs.updated));
    });
  }
  async read(id: string) {
    return databaseCall('read',async()=>{
      const [row] = await this.db.select({ ...header, head: runs.head }).from(runs).where(eq(runs.id, id));
      if (!row) throw new Error('Unknown objective');
      return row;
    });
  }
  async checkpoints(id: string) {
    return databaseCall('read',async()=>{
      return this.db.select({ seq: checkpoints.seq, payload: checkpoints.payload }).from(checkpoints)
        .where(eq(checkpoints.runId, id)).orderBy(desc(checkpoints.seq));
    });
  }
  async claim(id: string, owner: string) {
    return databaseCall('write',async()=>{
      if(!this.queued && (await this.db.select({id:jobs.id}).from(jobs).where(eq(jobs.id,id))).length)throw stale();
      const [row] = await this.db.update(runs).set({ owner, lease: expiry, status: 'running', updated: now })
        .where(and(eq(runs.id, id), or(inArray(runs.status, ['pending', 'interrupted']),
          and(eq(runs.status, 'running'), lte(runs.lease, now))))).returning();
      if (!row) throw stale();
      return row;
    });
  }
  async renew(id: string, owner: string) {
    const rows = await this.db.update(runs).set({ lease: expiry }).where(held(id, owner)).returning({ id: runs.id });
    return rows.length === 1;
  }
  async save(c: Claim, data: Snapshot, status: RunStatus, checkpoint: boolean) {
    return databaseCall('write',async()=>{
      await this.db.transaction(async tx => {
        const version = c.version + 1;
        const [row] = await tx.update(runs).set({ head: data, version, updated: now, status,
          ...(status === 'running' ? { lease: expiry } : { owner: null, lease: null }) })
          .where(locked(c)).returning({ id: runs.id });
        if (!row || data.run.id !== row.id) throw stale();
        await project(tx, data);
        if (checkpoint) await tx.insert(checkpoints).values({ runId: c.id, seq: version, payload: data });
        checkCurrentDeadline();
      });
    });
  }
  async release(c: Claim, status: 'interrupted' | 'recovery_required' | 'cancelled') {
    const [row] = await this.db.update(runs).set({ status, owner: null, lease: null,
      version: c.version + 1, updated: now }).where(locked(c)).returning({ id: runs.id });
    if (!row) throw stale();
  }
}
