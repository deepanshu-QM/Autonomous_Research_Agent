import {eq,and,desc,sql} from 'drizzle-orm';
import {history,jobs,deliveries,workers,letters,outbox,runs} from '@research/database';
import {Snapshot} from '@research/agent-core';
import {scope} from './store.ts';
import type {DB} from './access.ts';
import {QueueMetrics,WorkerHeartbeat,DeadLetterRecord,terminal,type WorkerConfiguration} from './schemas.ts';
import {z} from 'zod';

export async function listWorkers(db:DB,c:WorkerConfiguration){
 const rows=await db.select({worker:workers,expired:sql<boolean>`clock_timestamp()>${workers.heartbeat}+${c.WORKER_EXPIRY_MS}*interval '1 millisecond'`}).from(workers).where(eq(workers.queue,c.QUEUE_NAME)).orderBy(desc(workers.heartbeat));
 return rows.map(({worker:w,expired})=>({...WorkerHeartbeat.parse(w),state:w.state!=='stopped'&&expired?'unavailable':w.state,
   counts:z.record(z.string(),z.number()).parse(w.metrics)}));
}
export async function deadLetters(db:DB,c:WorkerConfiguration){
 return DeadLetterRecord.array().parse((await db.select({record:letters}).from(letters).innerJoin(jobs,eq(jobs.id,letters.runId))
  .where(scope(c)).orderBy(desc(letters.failed)).limit(100)).map(x=>x.record));
}
const average=(values:number[])=>values.length&&!values.some(v=>v<0)?Math.round(values.reduce((a,b)=>a+b,0)/values.length):null;
export async function metrics(db:DB,c:WorkerConfiguration){
 const pool=await listWorkers(db,c);
 const rows=await db.select().from(jobs).where(scope(c));
 const attempts=await db.select({attempt:deliveries,job:jobs,delivery:outbox}).from(deliveries)
  .innerJoin(jobs,eq(jobs.id,deliveries.runId)).innerJoin(outbox,and(eq(outbox.runId,jobs.id),eq(outbox.generation,1))).where(scope(c));
 const count=(s:string)=>rows.filter(j=>j.status===s).length;
 const sum=(k:string)=>pool.reduce((n,w)=>n+(w.counts[k]??0),0);
 const healthy=pool.filter(w=>w.state==='healthy');
 const capacity=healthy.reduce((n,w)=>n+w.concurrency,0);
 const [expired]=await db.select({n:sql<number>`count(*)::int`}).from(history).innerJoin(jobs,eq(history.runId,jobs.id)).where(and(scope(c),eq(history.type,'worker.stalled')));
 const [dead]=await db.select({n:sql<number>`count(*)::int`}).from(letters).innerJoin(jobs,eq(jobs.id,letters.runId)).where(scope(c));
 return QueueMetrics.parse({
  pending:count('pending_dispatch')+count('queued')+count('retry_scheduled')+count('interrupted'),active:count('running'),completed:count('completed'),failed:count('failed'),
  delayed:rows.filter(j=>!terminal.has(j.status)&&j.due.getTime()>Date.now()).length,
  waitMs:average(attempts.filter(a=>a.attempt.attempt===1).map(a=>a.attempt.started.getTime()-a.job.created.getTime())),
  executionMs:average(attempts.flatMap(({attempt:a})=>a.ended?[a.ended.getTime()-a.started.getTime()]:[])),
  heartbeatFailures:sum('heartbeatFailures'),leaseConflicts:sum('leaseConflicts'),duplicates:sum('duplicates'),stalled:Math.max(sum('stalled'),expired?.n??0),
  recoveries:sum('recoveries'),deadLetters:dead?.n??0,
  dispatchMs:average(attempts.flatMap(({delivery:d})=>d.published?[d.published.getTime()-d.created.getTime()]:[])),
  endToEndMs:average(rows.filter(j=>terminal.has(j.status)).map(j=>j.updated.getTime()-j.created.getTime())),
  utilization:capacity?healthy.reduce((n,w)=>n+w.active,0)/capacity:0});
}
export async function benchmarkSummary(db:DB,c:WorkerConfiguration){
 const rows=await db.select({head:runs.head,status:jobs.status,attempts:jobs.attempts}).from(jobs).innerJoin(runs,eq(runs.id,jobs.id)).where(scope(c));
 const snapshots=rows.map(row=>Snapshot.parse(row.head));
 const calls=snapshots.flatMap(s=>s.calls);
 const results=await metrics(db,c);
 return {...results,attempts:rows.reduce((n,r)=>n+r.attempts,0),tokens:calls.length&&calls.every(v=>v.usage)?calls.reduce((n,v)=>n+v.usage!.totalTokens,0):null,
  calls:calls.length,answers:snapshots.slice(0,2).map(s=>s.final?.answer),reasons:snapshots.map(s=>s.final?.terminationReason)};
}
