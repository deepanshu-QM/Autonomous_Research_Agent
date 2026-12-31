import {createHash} from 'node:crypto';
import {and,eq,gt,sql,asc,desc} from 'drizzle-orm';
import {jobs,outbox,history,runs,letters,SecurityRepository,PostgresRepository} from '@research/database';
import {initialSnapshot} from '@research/agent-core';
import {ApprovalManager,ApprovalDecision,InputGuardrail,securityBinding} from '@research/security';
import {observe,traceHeader} from '@research/reliability';
import {AgentJob,JobResult,JobConfiguration,JobEvent,QueueError,priorities,terminal,type WorkerConfiguration} from './schemas.ts';
import {authorized,checkActor,session,type Actor,type DB} from './access.ts';
import {locked,events,scope,head,budgetAvailable,schedule,cancelLocked,unsafe,now} from './store.ts';

export class JobProducer {
 constructor(readonly db:DB,readonly config:WorkerConfiguration){}
 async submit(user:Actor,input:unknown){
  const c=this.config;
  checkActor(c,user);
  const req=JobConfiguration.parse(input);
  if(req.priority==='critical')throw new QueueError(403);
  const id=crypto.randomUUID(),s=session(this.db,c,id);
  const fingerprint=createHash('sha256').update(JSON.stringify(req)).digest('hex');
  return observe('submission',()=>authorized(s,'submit',async()=>{
   if(new InputGuardrail().inspect(req.objective).action!=='continue'){
    await s.audit({id:crypto.randomUUID(),at:Date.now(),runId:id,principal:user.id,workspace:user.workspace,version:s.policy.version,kind:'input',reason:'unsafe',decision:'deny'});
    throw new QueueError(400);
   }
   const data=await initialSnapshot(req.objective);
   return this.db.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([c.QUEUE_NAME,user.workspace,user.id,req.key])},0))`);
    const [old]=await tx.select().from(jobs).where(and(scope(c),eq(jobs.key,req.key)));
    if(old){
     if(old.fingerprint!==fingerprint)throw new QueueError(409);
     return AgentJob.parse(old);
    }
    await new PostgresRepository(tx,true).create(data);
    const [job]=await tx.insert(jobs).values({id,queue:c.QUEUE_NAME,workspace:user.workspace,principal:user.id,key:req.key,
     fingerprint,priority:priorities[req.priority],status:'pending_dispatch',due:new Date(Date.now()+req.delayMs),
     trace:traceHeader()??null,policy:s.policy.version}).returning();
    await tx.insert(outbox).values({runId:id,generation:1,trace:job!.trace});
    await events.publish(tx,job!,'objective.accepted');
    return AgentJob.parse({id,status:'pending_dispatch'});
   });
  }),{objectiveId:id});
 }
 private async owned(user:Actor,id:string,review=false){
  checkActor(this.config,user,review);
  const [row]=await this.db.select().from(jobs).where(and(scope(this.config),eq(jobs.id,id)));
  if(!row)throw new QueueError(404);
  return row;
 }
 async status(user:Actor,id:string){
  const j=await this.owned(user,id);
  const data=['completed','partially_completed'].includes(j.status)?await head(this.db,j):undefined;
  return JobResult.parse({id,status:j.status,attempts:j.attempts,cancellationRequested:j.cancel,
    answer:data?.final?.answer??null});
 }
 async progress(user:Actor,id:string,after=0){
  await this.owned(user,id);
  return JobEvent.array().parse(await this.db.select().from(history).where(and(eq(history.runId,id),gt(history.seq,after))).orderBy(asc(history.seq)).limit(100));
 }
 async cancel(user:Actor,id:string){
  await this.owned(user,id);
  return this.db.transaction(async tx=>{
   const j=await locked(tx,this.config,id);
   if(terminal.has(j.status)||j.cancel)return AgentJob.parse(j);
   await tx.update(jobs).set({cancel:true}).where(eq(jobs.id,id));
   await events.publish(tx,j,'cancellation.requested');
   await new ApprovalManager(new SecurityRepository(tx)).cancelRun(id);
   await cancelLocked(tx,j);
   return AgentJob.parse(j);
  });
 }
 async approvals(user:Actor,id:string){
  await this.owned(user,id,user.role==='reviewer');
  return new SecurityRepository(this.db).list(id);
 }
 async decide(user:Actor,input:ApprovalDecision){
  checkActor(this.config,user,true);
  const decision=ApprovalDecision.parse(input);
  const record=await new SecurityRepository(this.db).find(decision.id);
  if(!record)throw new QueueError(404);
  const id=record.runId;
  return this.db.transaction(async tx=>{
   const j=await locked(tx,this.config,id);
   if(j.status!=='waiting_for_approval'||j.cancel||j.policy!==session(this.db,this.config,id).policy.version||
      record.version!==j.policy||record.principal.id!==j.principal||record.principal.workspace!==j.workspace)throw new QueueError(409);
   const manager=new ApprovalManager(new SecurityRepository(tx));
   if(!await manager.decide(decision,{id:user.id,workspace:user.workspace,roles:['approver']}))throw new QueueError(409);
   if(decision.action==='approved'){
     if(!budgetAvailable(await head(tx,j)))throw new QueueError(409);
     await schedule(tx,j,'pending_dispatch');
   }
   else await cancelLocked(tx,j);
   return AgentJob.parse(j);
  });
 }
 async redrive(user:Actor,id:string){
  await this.owned(user,id);
  const s=session(this.db,this.config,id);
  return authorized(s,'redrive',()=>this.db.transaction(async tx=>{
   const j=await locked(tx,this.config,id);
   const [letter]=await tx.select().from(letters).where(eq(letters.runId,id)).orderBy(desc(letters.attempt)).limit(1);
   const data=await head(tx,j);
   if(j.cancel||j.policy!==s.policy.version||j.status!=='failed'||data.securityBinding!==securityBinding()||!letter?.eligible||letter.redriven||!budgetAvailable(data)||unsafe(data))throw new QueueError(409);
   await tx.update(letters).set({redriven:now}).where(and(eq(letters.runId,id),eq(letters.attempt,letter.attempt)));
   await schedule(tx,j,'pending_dispatch');
   return AgentJob.parse(j);
  }));
 }
}
