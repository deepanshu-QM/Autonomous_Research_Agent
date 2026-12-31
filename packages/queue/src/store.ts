import {and,asc,desc,eq,sql} from 'drizzle-orm';
import {jobs,history,outbox,deliveries,letters,checkpoints,runs,approvals,SecurityRepository} from '@research/database';
import {Snapshot,type RunStatus} from '@research/agent-core';
import {ApprovalManager,ApprovalPending,ApprovalRequest} from '@research/security';
import {classify,observe,traceHeader} from '@research/reliability';
import {JobStatus,QueueError,type WorkerConfiguration} from './schemas.ts';
import {session,type DB,type Tx} from './access.ts';

export type Row=typeof jobs.$inferSelect;
export const now=sql`clock_timestamp()`;
export function scope(c:WorkerConfiguration){
 return and(eq(jobs.queue,c.QUEUE_NAME),eq(jobs.workspace,c.QUEUE_WORKSPACE),eq(jobs.principal,c.QUEUE_OWNER));
}
export async function locked(tx:Tx,c:WorkerConfiguration,id:string){
 const [j]=await tx.select().from(jobs).where(and(scope(c),eq(jobs.id,id))).for('update');
 if(!j)throw new QueueError(404);
 return j;
}
export interface EventPublisher{publish(tx:Tx,j:Row,type:string,task?:string):Promise<void>}
export const events:EventPublisher={async publish(tx,j,type,task){
 const [next]=await tx.update(jobs).set({eventCount:sql`${jobs.eventCount}+1`}).where(eq(jobs.id,j.id)).returning({seq:jobs.eventCount});
 await tx.insert(history).values({runId:j.id,seq:next!.seq,type,task:task??null});
}};
const dispatchable=['pending_dispatch','queued','retry_scheduled','interrupted'];
export function canTransition(from:string,to:JobStatus){
 if(dispatchable.includes(from))return ['queued','running','cancelled','recovery_required','budget_exhausted','failed'].includes(to);
 if(from==='running')return ['completed','partially_completed','cancelled','recovery_required','budget_exhausted','failed','retry_scheduled','waiting_for_approval','interrupted'].includes(to);
 if(from==='waiting_for_approval')return ['pending_dispatch','cancelled','recovery_required','budget_exhausted'].includes(to);
 return from==='failed'&&to==='pending_dispatch';
}
export async function state(tx:Tx,j:Row,status:JobStatus,type:string){
 if(!canTransition(j.status,status))throw new QueueError(409);
 await tx.update(jobs).set({status,updated:now,...(status==='running'?{}:{fence:null,worker:null,heartbeat:null})}).where(eq(jobs.id,j.id));
 j.status=status;
 await events.publish(tx,j,type);
}
export async function schedule(tx:Tx,j:Row,status:'pending_dispatch'|'retry_scheduled'|'interrupted',delay=0){
 j.generation++;
 await tx.update(jobs).set({generation:j.generation,due:new Date(Date.now()+delay),worker:null,fence:null}).where(eq(jobs.id,j.id));
 await tx.insert(outbox).values({runId:j.id,generation:j.generation,trace:traceHeader()??j.trace});
 await state(tx,j,status,status==='retry_scheduled'?'retry.scheduled':status==='interrupted'?'objective.interrupted':'continuation.scheduled');
}
export function unsafe(data:Snapshot){
 return data.attempts.some(a=>a.operations.some(o=>o.status==='uncertain'||(o.status==='pending'&&o.safety!=='safe')));
}
export function budgetAvailable(data:Snapshot){
 return !data.final&&data.deadline>Date.now()&&data.calls.length<data.limits.maxLLMCalls&&
 data.tools.length<data.limits.maxToolCalls&&data.attempts.length<=data.limits.maxTaskAttempts&&
 data.calls.reduce((n,c)=>n+(c.usage?.totalTokens??0),0)<data.limits.maxTokens;
}
export async function head(tx:Pick<DB,'select'>,j:Row){
 const [run]=await tx.select().from(runs).where(eq(runs.id,j.id));
 return Snapshot.parse(run?.head);
}
export async function closeAttempt(tx:Tx,j:Row,result:string,category?:string){
 await tx.update(deliveries).set({ended:now,result,category:category??null}).where(and(eq(deliveries.runId,j.id),eq(deliveries.attempt,j.attempts),sql`${deliveries.ended} is null`));
}
export async function dead(tx:Tx,j:Row,category:string,eligible=false,status:'failed'|'recovery_required'|'budget_exhausted'='failed'){
 const [cp]=await tx.select({seq:checkpoints.seq}).from(checkpoints).where(eq(checkpoints.runId,j.id)).orderBy(desc(checkpoints.seq)).limit(1);
 await tx.insert(letters).values({runId:j.id,attempt:j.attempts,category,lastError:category,checkpoint:cp?.seq??0,eligible}).onConflictDoNothing();
 await state(tx,j,status,'objective.'+status);
}
export async function cancelLocked(tx:Tx,j:Row){
 const data=await head(tx,j);
 const ambiguous=unsafe(data);
 await tx.update(runs).set({owner:null,lease:null,status:ambiguous?'recovery_required':'cancelled',updated:now,version:sql`${runs.version}+1`}).where(eq(runs.id,j.id));
 await closeAttempt(tx,j,ambiguous?'recovery_required':'cancelled');
 if(ambiguous)return dead(tx,j,'ambiguous',false,'recovery_required');
 await state(tx,j,'cancelled','objective.cancelled');
}
export function backoff(failures:number,random=Math.random){
 return Math.floor(Math.min(30000,1000*2**Math.min(10,failures))*(0.5+random()/2));
}
export async function interrupted(tx:Tx,j:Row,cause:unknown,status:RunStatus){
 const category=cause instanceof ApprovalPending?'approval':classify(cause).category;
 await closeAttempt(tx,j,status,category);
 if(status==='recovery_required')return dead(tx,j,'ambiguous',false,'recovery_required');
 const data=await head(tx,j);
 if(unsafe(data))return dead(tx,j,'ambiguous',false,'recovery_required');
 if(j.cancel)return cancelLocked(tx,j);
 const waiting=await tx.select().from(approvals).where(and(eq(approvals.runId,j.id),sql`${approvals.record}->>'status'='pending'`));
 if(waiting.length){
  await tx.update(jobs).set({worker:null,fence:null,heartbeat:null}).where(eq(jobs.id,j.id));
  return state(tx,j,'waiting_for_approval','approval.required');
 }
 if(!budgetAvailable(data))return dead(tx,j,'budget',false,'budget_exhausted');
 const retryable=['provider','network','database','timeout','server','shutdown','conflict','rate_limit','backpressure','open'].includes(category);
 if(!retryable||j.failures>=2)return dead(tx,j,category,retryable);
 const delay=backoff(j.failures);
 if(Date.now()+delay>=data.deadline)return dead(tx,j,'budget',false,'budget_exhausted');
 await tx.update(jobs).set({failures:j.failures+1}).where(eq(jobs.id,j.id));
 await observe('job_retry',()=>schedule(tx,j,category==='shutdown'?'interrupted':'retry_scheduled',delay));
}

// The approval transaction can commit just before a process exits. This sweep repairs that gap.
export async function reconcile(db:DB,c:WorkerConfiguration){
 const rows=await db.select({id:jobs.id}).from(jobs).innerJoin(runs,eq(runs.id,jobs.id))
   .where(and(scope(c),sql`(${jobs.status}='waiting_for_approval' or
     (${jobs.status}='running' and ${runs.lease}<=clock_timestamp()))`)).orderBy(asc(jobs.updated)).limit(100);
 for(const {id} of rows)await db.transaction(async tx=>{
  const j=await locked(tx,c,id);
  if(j.status==='running'){
   const [expired]=await tx.update(runs).set({status:'interrupted',owner:null,lease:null,updated:now,version:sql`${runs.version}+1`})
     .where(and(eq(runs.id,id),eq(runs.status,'running'),sql`${runs.lease}<=clock_timestamp()`)).returning({id:runs.id});
   if(expired){
    await events.publish(tx,j,'worker.stalled');
    await interrupted(tx,j,{code:'ETIMEDOUT'},'interrupted');
   }
  }else if(j.status==='waiting_for_approval'){
    const [pending]=await tx.select().from(approvals).where(eq(approvals.runId,id)).orderBy(desc(approvals.expires)).limit(1);
    if(!pending)return dead(tx,j,'missing_approval',false,'recovery_required');
    const current=ApprovalRequest.parse(pending.record);
    const data=await head(tx,j);
    if(j.policy!==session(db,c,id).policy.version||current.version!==j.policy){
      await new ApprovalManager(new SecurityRepository(tx)).cancelRun(id);
      return dead(tx,j,'policy_changed',false,'recovery_required');
    }
    if(!budgetAvailable(data)){
      await new ApprovalManager(new SecurityRepository(tx)).cancelRun(id);
      return dead(tx,j,'budget',false,'budget_exhausted');
    }
    if(current.status==='approved'&&current.expires>Date.now()&&!j.cancel){
      await schedule(tx,j,'pending_dispatch');
    }else if(current.status!=='pending'||current.expires<=Date.now()||j.cancel){
      await new ApprovalManager(new SecurityRepository(tx)).cancelRun(id);
      await cancelLocked(tx,j);
    }
  }
  if(j.status==='waiting_for_approval')await tx.update(jobs).set({updated:now}).where(eq(jobs.id,id));
 });
}
