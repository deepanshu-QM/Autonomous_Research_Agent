import {Worker} from 'bullmq';
import {and,eq} from 'drizzle-orm';
import {jobs,workers} from '@research/database';
import {AgentOrchestrator,CheckpointManager,type OrchestratorOptions} from '@research/agent-core';
import {ApprovalPending,securityBinding} from '@research/security';
import {Reliability,withTrace} from '@research/reliability';
import {authorized,grants,session,type DB} from './access.ts';
import {AgentJobPayload,deliveryId,type WorkerConfiguration,type WorkerState} from './schemas.ts';
import {locked,dead,scope,now,head} from './store.ts';
import {sharedInference} from './admission.ts';
import {DeliveryRepository} from './persistence.ts';
import {redis} from './dispatcher.ts';

export class AgentWorker{
 readonly id=crypto.randomUUID();
 private running=new Map<string,AbortController>();
 private consumer?:Worker;
 private timer?:ReturnType<typeof setInterval>;
 private state:WorkerState='healthy';
 readonly metrics={busyMs:0,duplicates:0,leaseConflicts:0,heartbeatFailures:0,stalled:0,recoveries:0};
 constructor(private db:DB,private c:WorkerConfiguration,private runtime:Reliability,
   private options:()=>Omit<OrchestratorOptions,'permissions'>,limitInference=true){
    if(limitInference)runtime.sharedInference=sharedInference(db);
 }
 async heartbeat(){
  const row={id:this.id,queue:this.c.QUEUE_NAME,active:this.running.size,concurrency:this.c.WORKER_CONCURRENCY,
    capabilities:grants,state:this.state,heartbeat:now,metrics:{...this.metrics}};
  await this.db.insert(workers).values(row).onConflictDoUpdate({target:workers.id,set:row});
 }
 async start(){
  await this.heartbeat();
  this.timer=setInterval(()=>void this.heartbeat().catch(()=>{this.metrics.heartbeatFailures++}),this.c.WORKER_HEARTBEAT_MS);
  this.consumer=new Worker(this.c.QUEUE_NAME,job=>this.process(job.data,job.id),{connection:redis(this.c,true),
    concurrency:this.c.WORKER_CONCURRENCY,maxStalledCount:1,lockDuration:120000,lockRenewTime:15000});
  this.consumer.on('error',()=>this.runtime.event('worker','failure','network'));
  this.consumer.on('stalled',()=>{this.metrics.stalled++});
 }
 async process(input:unknown,delivery?:string){
  const payload=AgentJobPayload.parse(input);
  const {objectiveId:id,generation}=payload;
  if(delivery!==deliveryId(id,generation))throw Error('Invalid delivery');
  if(this.running.has(id)||this.state!=='healthy'){this.metrics.duplicates++;return}
  const started=performance.now();
  const controller=new AbortController();
  this.running.set(id,controller);
  let polling=false;
  const monitor=setInterval(()=>{
    if(polling)return;
    polling=true;
    void this.db.select({cancel:jobs.cancel,gen:jobs.generation}).from(jobs).where(eq(jobs.id,id))
     .then(([j])=>{if(!j||j.cancel||j.gen!==generation)controller.abort()},()=>{this.metrics.heartbeatFailures++}).finally(()=>{polling=false});
  },Math.min(this.c.QUEUE_POLL_MS,500));
  try{
   await withTrace(payload.trace,()=>this.runtime.run(async signal=>{
    const security=session(this.db,this.c,id);
    const [job]=await this.db.select().from(jobs).where(and(scope(this.c),eq(jobs.id,id)));
    if(!job||job.generation!==generation||job.cancel||!['queued','pending_dispatch','retry_scheduled','interrupted'].includes(job.status)){
      this.metrics.duplicates++;return;
    }
    if(job.due.getTime()>Date.now())return;
    this.runtime.telemetry.queueDelay(job.created,id);
    await authorized(security,'execute',async()=>{
     const data=await head(this.db,job).catch((error:unknown)=>{
       if(error instanceof Error&&error.name==='ZodError')return undefined;
       throw error;
     });
     if(!data||job.policy!==security.policy.version||data.securityBinding!==securityBinding()){
       await this.db.transaction(async tx=>{
        const current=await locked(tx,this.c,id);
        if(current.generation===generation&&current.status===job.status)await dead(tx,current,data?'authorization':'invalid_snapshot',false,'recovery_required');
       });
       return;
     }
     const repository=new DeliveryRepository(this.db,this.c,payload,this.id);
     const manager=new CheckpointManager(repository);
     const agent=new AgentOrchestrator({...this.options(),permissions:new Set(grants)});
     const recovery=job.failures>0;
     const result=await this.runtime.observe('worker',()=>agent.resume(manager,id,signal));
     if(recovery&&result.status==='completed')this.metrics.recoveries++;
    });
   },controller.signal,id));
  }catch(e){
   if(e instanceof ApprovalPending||controller.signal.aborted)return;
   const [j]=await this.db.select().from(jobs).where(eq(jobs.id,id));
   if(j?.status==='running'&&j.worker!==this.id){this.metrics.leaseConflicts++;return}
   if(j&&(j.generation!==generation||j.status==='failed'||j.status==='recovery_required'))return;
   throw Error('Worker delivery interrupted');
  }finally{
   this.metrics.busyMs+=performance.now()-started;
   clearInterval(monitor);this.running.delete(id);
  }
 }
 async close(){
  this.state='draining';
  clearInterval(this.timer);
  const closing=this.consumer?.pause(true).catch(()=>{});
  await this.heartbeat().catch(()=>{});
  await this.runtime.shutdown();
  await closing;
  await this.consumer?.close(true);
  this.state='stopped';
  await this.heartbeat().catch(()=>{});
 }
}
