import {buildApp} from '../../../apps/api/src/app.ts';
import {it,describe,expect,beforeAll,afterAll} from 'vitest';
import {setTimeout as delay} from 'node:timers/promises';
import {eq,sql} from 'drizzle-orm';
import {connect,runs,jobs,outbox} from '@research/database';
import {Reliability} from '@research/reliability';
import {LLMGateway} from '@research/llm';
import {ToolRegistry,ToolDispatcher,calculator} from '@research/tools';
import {scenario} from '../../../apps/playground/src/scenario.ts';
import {JobProducer,WorkerConfiguration,AgentWorker,actor,OutboxDispatcher,deliveryId,DeliveryRepository,reconcile,sharedInference} from '../src/index.ts';

describe.skipIf(process.env.RUN_QUEUE_TESTS!=='1')('durable delivery',()=>{
 const c=WorkerConfiguration.parse({...process.env,QUEUE_NAME:'test-'+crypto.randomUUID(),QUEUE_REQUIRE_APPROVAL:'false',QUEUE_POLL_MS:100});
 const user=actor(c),reviewer=actor(c,true);
 let db:ReturnType<typeof connect>,producer:JobProducer,dispatcher:OutboxDispatcher;
 const runtime=new Reliability();
 const registry=new ToolRegistry();registry.register(calculator);
 const options=()=>({gateway:new LLMGateway(scenario('success'),5000),dispatcher:new ToolDispatcher(registry)});
 const input=(key=crypto.randomUUID() as string)=>({key,objective:'Add two and three, then double.'});
 beforeAll(async()=>{
  if(!process.env.POSTGRES_DB?.endsWith('_test'))throw Error('Use a dedicated database');
  db=connect(process.env);await db.migrate();
  producer=new JobProducer(db.db,c);dispatcher=new OutboxDispatcher(db.db,c,runtime);
 },30000);
 afterAll(async()=>{
  if(dispatcher){await dispatcher.queue.obliterate({force:true});await dispatcher.close()}
  await runtime.shutdown();await db?.close();
 });
 it('accepts once without Redis and reconciles duplicate publication',async()=>{
   const req=input();
   const [a,b]=await Promise.all([producer.submit(user,req),producer.submit(user,req)]);
   expect(a).toEqual(b);
   await expect(producer.submit(user,{...req,objective:'changed'})).rejects.toMatchObject({status:409});
   expect((await db.db.select().from(outbox).where(eq(outbox.runId,a.id)))).toHaveLength(1);
   await expect(producer.status({...user,workspace:'elsewhere'},a.id)).rejects.toThrow();
   await expect(producer.progress({...user,id:'elsewhere'},a.id)).rejects.toThrow();
   await dispatcher.tick();
   await db.db.update(outbox).set({checked:null,published:null}).where(eq(outbox.runId,a.id));
   await dispatcher.tick();
   expect(await dispatcher.queue.getPrioritizedCount()).toBe(1);
   expect((await dispatcher.queue.getJob(deliveryId(a.id,1)))?.data.objectiveId).toBe(a.id);
   await producer.cancel(user,a.id);
   expect((await producer.status(user,a.id)).status).toBe('cancelled');
 },20000);
 it('executes through Redis, orders events and ignores a duplicate after completion',async()=>{
   const worker=new AgentWorker(db.db,c,new Reliability(),options);
   try{
    const {id}=await producer.submit(user,input());
    await worker.start();await dispatcher.tick();
    for(let i=0;i<150;i++){
     if((await producer.status(user,id)).status==='completed')break;
     await delay(100);
    }
    const status=await producer.status(user,id);
    expect(status).toMatchObject({status:'completed',attempts:1,answer:'T1: 5\nT2: 10'});
    await worker.process({objectiveId:id,generation:1},deliveryId(id,1));
    expect(worker.metrics.duplicates).toBeGreaterThan(0);
    const rows=await producer.progress(user,id);
    expect(rows.map(r=>r.seq)).toEqual(rows.map((_,i)=>i+1));
    expect(rows.map(r=>r.type)).toContain('tool.completed');
    expect(await producer.progress(user,id,2)).toEqual(rows.slice(2));
   }finally{await worker.close()}
 },30000);
 it('approval pauses without retaining a worker and resumes once',async()=>{
   const config={...c,QUEUE_REQUIRE_APPROVAL:'true' as const};
   const api=new JobProducer(db.db,config);
   const worker=new AgentWorker(db.db,config,new Reliability(),options);
   const {id}=await api.submit(user,input());
   for(let gen=1;gen<=3;gen++){
    await worker.process({objectiveId:id,generation:gen},deliveryId(id,gen));
    if(gen===3)break;
    expect((await api.status(user,id)).status).toBe('waiting_for_approval');
    const record=(await api.approvals(user,id)).find(r=>r.status==='pending')!;
    const request={id:record.id,action:'approved' as const};
    await expect(api.decide(user,request)).rejects.toThrow();
    const outcomes=await Promise.allSettled([api.decide(reviewer,request),api.decide(reviewer,request)]);
    expect(outcomes.filter(x=>x.status==='fulfilled')).toHaveLength(1);
   }
   expect((await api.status(user,id)).status).toBe('completed');
   await worker.close();
 },30000);
 it('fences two competing claims, recovers a lost worker and rejects its late save',async()=>{
  const {id}=await producer.submit(user,input());
  const payload={objectiveId:id,generation:1};
  const repos=[0,1].map(()=>new DeliveryRepository(db.db,c,payload,crypto.randomUUID()));
  const owners=repos.map(()=>crypto.randomUUID());
  const claims=await Promise.allSettled(repos.map((r,i)=>r.claim(id,owners[i]!)));
  const winner=claims.findIndex(o=>o.status==='fulfilled');
  expect(claims.filter(o=>o.status==='fulfilled')).toHaveLength(1);
  await db.db.update(runs).set({lease:sql`clock_timestamp()-interval '1 second'`}).where(eq(runs.id,id));
  await reconcile(db.db,c);
  expect((await producer.status(user,id)).status).toBe('retry_scheduled');
  await expect(repos[winner]!.release({id,owner:owners[winner]!,version:0},'interrupted')).rejects.toThrow();
  await delay(1100);
  const worker=new AgentWorker(db.db,c,new Reliability(),options);
  await worker.process({objectiveId:id,generation:2},deliveryId(id,2));
  expect((await producer.status(user,id)).status).toBe('completed');
  await worker.close();
 },20000);
 it('validates local credentials and rejects spoofed identity fields',async()=>{
   const userToken='u'.repeat(40),reviewerToken='r'.repeat(40);
   const app=buildApp(undefined,{producer,userToken,reviewerToken,runtime});
   try{
    const headers={authorization:'Bearer '+userToken};
    const post={url:'/objectives',method:'POST' as const};
    expect((await app.inject({...post,payload:input()})).statusCode).toBe(401);
    expect((await app.inject({...post,headers,payload:{...input(),principal:'root'}})).statusCode).toBe(400);
    const accepted=await app.inject({...post,headers,payload:input()});
    expect(accepted.statusCode).toBe(202);
    const url='/objectives/'+accepted.json<{id:string}>().id;
    expect((await app.inject({url,headers:{authorization:'Bearer '+reviewerToken}})).statusCode).toBe(403);
    expect((await app.inject({url:url+'/events?after=0',headers})).statusCode).toBe(200);
    expect((await app.inject({url:url+'/cancel',method:'POST',headers})).statusCode).toBe(202);
   }finally{await app.close()}
 });
 it('keeps a durable request while Redis is offline, then publishes it',async()=>{
   const isolated=new OutboxDispatcher(db.db,{...c,REDIS_PORT:1},runtime);
   const {id}=await producer.submit(user,input());
   try{
    await expect(isolated.tick()).rejects.toThrow();
    expect((await producer.status(user,id)).status).toBe('pending_dispatch');
   }finally{await isolated.close()}
   await dispatcher.tick();
   expect((await producer.status(user,id)).status).toBe('queued');
   await producer.cancel(user,id);
 },15000);
 it('cancels a running inference across separate clients and discards late output',async()=>{
   const {id}=await producer.submit(user,input());
   const slow=scenario('success');
   const original=slow.generateWithSchema!;
   let entered!:()=>void;
   const started=new Promise<void>(r=>{entered=r});
   slow.generateWithSchema=async(...args)=>{entered();await delay(1000);return original(...args)};
   const worker=new AgentWorker(db.db,c,new Reliability(),()=>({...options(),gateway:new LLMGateway(slow,3000)}));
   const task=worker.process({objectiveId:id,generation:1},deliveryId(id,1));
   await started;
   await producer.cancel(user,id);
   await task;
   expect((await producer.status(user,id)).status).toBe('cancelled');
   await worker.close();
 },15000);
 it('limits retry amplification and only allows scoped redrive',async()=>{
  const {id}=await producer.submit(user,input());
  const original=(await db.db.select().from(runs).where(eq(runs.id,id)))[0]!;
  for(let generation=1;generation<=3;generation++){
    await db.db.update(jobs).set({due:new Date(0)}).where(eq(jobs.id,id));
    const repo=new DeliveryRepository(db.db,c,{objectiveId:id,generation},crypto.randomUUID());
    const owner=crypto.randomUUID();
    const claim=await repo.claim(id,owner);
    await repo.release({id,owner,version:claim.version},'interrupted',{code:'ETIMEDOUT'});
  }
  expect((await producer.status(user,id)).status).toBe('failed');
  await expect(producer.redrive(reviewer,id)).rejects.toThrow();
  await producer.redrive(user,id);
  await expect(producer.redrive(user,id)).rejects.toThrow();
  const [after]=await db.db.select().from(runs).where(eq(runs.id,id));
  expect(after?.head).toEqual(original.head);
  await producer.cancel(user,id);
 });
 it('orders priority and defers a scheduled delivery without accepting permissions in Redis',async()=>{
  const normal=await producer.submit(user,{...input(),priority:'normal'});
  const high=await producer.submit(user,{...input(),priority:'high'});
  const late=await producer.submit(user,{...input(),delayMs:300000});
  await dispatcher.tick();
  const ids=(await dispatcher.queue.getPrioritized()).map(j=>j.data.objectiveId);
  expect(ids.indexOf(high.id)).toBeGreaterThanOrEqual(0);
  expect(ids.indexOf(high.id)).toBeLessThan(ids.indexOf(normal.id));
  const delayed=await dispatcher.queue.getJob(deliveryId(late.id,1));
  expect(await delayed?.getState()).toBe('delayed');
  expect(Object.keys(delayed?.data??{}).sort()).toEqual(['generation','objectiveId']);
  for(const job of [normal,high,late])await producer.cancel(user,job.id);
 },15000);
 it('cancels pending approval and disallows continuation',async()=>{
   const config={...c,QUEUE_REQUIRE_APPROVAL:'true' as const};
   const api=new JobProducer(db.db,config);
   const worker=new AgentWorker(db.db,config,new Reliability(),options);
   const {id}=await api.submit(user,input());
   await worker.process({objectiveId:id,generation:1},deliveryId(id,1));
   const pending=(await api.approvals(user,id))[0]!;
   await api.cancel(user,id);
   await expect(api.decide(reviewer,{id:pending.id,action:'approved'})).rejects.toThrow();
   expect((await api.approvals(user,id))[0]?.status).toBe('cancelled');
   await worker.close();
 },15000);
 it('serializes inference across two clients',async()=>{
   let active=0,max=0;
   const enter=sharedInference(db.db);
   await Promise.all([1,2].map(()=>enter(AbortSignal.timeout(3000),async()=>{
    active++;max=Math.max(max,active);await delay(80);active--;
   })));
   expect(max).toBe(1);
 });
});
