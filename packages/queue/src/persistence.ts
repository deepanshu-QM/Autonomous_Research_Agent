import {and,eq,sql} from 'drizzle-orm';
import {PostgresRepository,jobs,deliveries,outbox} from '@research/database';
import {stale,type RunRepository,type Claim,type Snapshot,type RunStatus} from '@research/agent-core';
import {observe} from '@research/reliability';
import {locked,state,events,now,dead,interrupted,closeAttempt} from './store.ts';
import type {DB,Tx} from './access.ts';
import type {AgentJobPayload,WorkerConfiguration} from './schemas.ts';

// The engine still owns the run lease. Job metadata and engine writes use one transaction.
export class DeliveryRepository implements RunRepository {
 private base:PostgresRepository;
 constructor(private db:DB,private c:WorkerConfiguration,private payload:AgentJobPayload,private worker:string){
  this.base=new PostgresRepository(db,true);
 }
 async create():Promise<never>{throw Error('Only the producer can create queued runs')}
 read(id:string){return this.base.read(id)}
 list(){return this.base.list()}
 checkpoints(id:string){return observe('recovery',()=>this.base.checkpoints(id))}
 async claim(id:string,owner:string){
  return observe('lease',()=>this.db.transaction(async tx=>{
   const j=await locked(tx,this.c,id);
   if(id!==this.payload.objectiveId||j.generation!==this.payload.generation||j.cancel||j.due.getTime()>Date.now()||
     !['queued','pending_dispatch','retry_scheduled','interrupted'].includes(j.status))throw stale();
   const result=await new PostgresRepository(tx,true).claim(id,owner);
   if(j.status!=='queued')await state(tx,j,'queued','job.queued');
   await tx.update(outbox).set({published:sql`coalesce(${outbox.published},clock_timestamp())`}).where(and(eq(outbox.runId,id),eq(outbox.generation,j.generation)));
   await tx.update(jobs).set({worker:this.worker,attempts:j.attempts+1,fence:owner,heartbeat:now}).where(eq(jobs.id,id));
   await tx.insert(deliveries).values({runId:id,attempt:j.attempts+1,fence:owner,worker:this.worker});
   await state(tx,j,'running','worker.started');
   return result;
  }));
 }
 private async owned(tx:Tx,id:string,owner:string){
  const j=await locked(tx,this.c,id);
  if(j.generation!==this.payload.generation||j.worker!==this.worker||j.fence!==owner||j.status!=='running')throw stale();
  return j;
 }
 async renew(id:string,owner:string){
  return this.db.transaction(async tx=>{
   const j=await this.owned(tx,id,owner);
   if(j.cancel)return false;
   const ok=await new PostgresRepository(tx,true).renew(id,owner);
   if(ok)await tx.update(jobs).set({heartbeat:now}).where(eq(jobs.id,id));
   return ok;
  });
 }
 async save(c:Claim,data:Snapshot,status:RunStatus,checkpoint:boolean){
  return this.db.transaction(async tx=>{
   const j=await this.owned(tx,c.id,c.owner);
   if(j.cancel)throw stale();
   await new PostgresRepository(tx,true).save(c,data,status,checkpoint);
   for(const item of data.run.events.slice(j.cursor))await events.publish(tx,j,item.type,item.taskId);
   const completed=data.attempts.flatMap(a=>a.operations).filter(o=>o.status==='confirmed').length;
   for(let i=j.tools;i<completed;i++)await events.publish(tx,j,'tool.completed');
   if(checkpoint)await events.publish(tx,j,'checkpoint.saved');
   await tx.update(jobs).set({cursor:data.run.events.length,tools:completed,heartbeat:now}).where(eq(jobs.id,c.id));
   if(status==='running')return;
   await closeAttempt(tx,j,status,status==='failed'||status==='budget_exhausted'?data.final?.terminationReason:undefined);
   if(status==='failed'||status==='budget_exhausted')return dead(tx,j,data.final?.terminationReason??'failed',false,status);
   if(status==='pending'||status==='interrupted'||status==='recovery_required')throw stale();
   await state(tx,j,status,'job.'+status);
  });
 }
 async release(c:Claim,status:'interrupted'|'cancelled'|'recovery_required',reason?:unknown){
  return this.db.transaction(async tx=>{
   const j=await this.owned(tx,c.id,c.owner);
   await new PostgresRepository(tx,true).release(c,status);
   await interrupted(tx,j,reason,status);
  });
 }
}

