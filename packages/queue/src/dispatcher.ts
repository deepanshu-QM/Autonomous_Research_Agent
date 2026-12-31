import {Queue} from 'bullmq';
import {and,eq,asc,inArray,sql} from 'drizzle-orm';
import {jobs,outbox} from '@research/database';
import {traceHeader,withTrace,type Reliability} from '@research/reliability';
import {deliveryId,AgentJobPayload,type WorkerConfiguration} from './schemas.ts';
import {locked,now,reconcile,scope,state} from './store.ts';
import type {DB} from './access.ts';

export function redis(c:WorkerConfiguration,worker=false){
 return {host:c.REDIS_HOST,port:c.REDIS_PORT,connectTimeout:2000,maxRetriesPerRequest:worker?null:1,
  ...(worker?{}:{commandTimeout:3000,retryStrategy:(n:number)=>n<=1?100:null})};
}
export class OutboxDispatcher {
 queue:Queue;
 private disconnected=false;
 constructor(private db:DB,private c:WorkerConfiguration,private runtime:Reliability){
  this.queue=this.open();
 }
 private open(){
  const queue=new Queue(this.c.QUEUE_NAME,{connection:redis(this.c)});
  queue.on('error',()=>{this.disconnected=true;this.runtime.event('dispatch','failure','network')});
  return queue;
 }
 async tick(){
  if(this.disconnected){
   await this.queue.close().catch(()=>{});
   this.disconnected=false;
   this.queue=this.open();
  }
  await reconcile(this.db,this.c);
  const rows=await this.db.select({job:jobs,record:outbox}).from(outbox).innerJoin(jobs,
    and(eq(jobs.id,outbox.runId),eq(jobs.generation,outbox.generation)))
    .where(and(scope(this.c),eq(jobs.cancel,false),inArray(jobs.status,['pending_dispatch','queued','retry_scheduled','interrupted']),
     sql`(${outbox.checked} is null or ${outbox.checked}<clock_timestamp()-interval '10 seconds')`))
    .orderBy(sql`${outbox.checked} nulls first`,asc(outbox.created)).limit(50);
  for(const {job:j,record} of rows){
   if(!this.runtime.accepting)break;
   await withTrace(record.trace??undefined,()=>this.runtime.observe('dispatch',async()=>{
    const jobId=deliveryId(j.id,j.generation);
    const payload=AgentJobPayload.parse({objectiveId:j.id,generation:j.generation,trace:traceHeader()});
    // The Redis write intentionally runs outside SQL. Re-publish the same ID after a crash.
    const existing=await this.queue.getJob(jobId);
    if(existing&&['failed','completed'].includes(await existing.getState()))await existing.remove();
    await this.queue.add('objective',payload,{jobId,attempts:1,priority:j.priority,delay:Math.max(0,j.due.getTime()-Date.now()),
      removeOnComplete:true,removeOnFail:true});
    await this.db.transaction(async tx=>{
     const current=await locked(tx,this.c,j.id);
     if(current.generation!==j.generation)return;
     await tx.update(outbox).set({checked:now,published:sql`coalesce(${outbox.published},clock_timestamp())`})
       .where(and(eq(outbox.runId,j.id),eq(outbox.generation,j.generation)));
     if(['pending_dispatch','retry_scheduled','interrupted'].includes(current.status))await state(tx,current,'queued','job.queued');
    });
   },{objectiveId:j.id}));
  }
 }
 async close(){await this.queue.close().catch(()=>{})}
}
