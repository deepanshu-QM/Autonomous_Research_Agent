import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {Reliability} from '@research/reliability';
import {WorkerConfiguration,OutboxDispatcher,JobProducer,actor,terminal,benchmarkSummary,type DB} from '@research/queue';

function launch(queue:string,live:boolean,crash:boolean){
 const child=spawn(process.execPath,['apps/worker/src/index.ts',live?'live':'fixture'],{
  env:{...process.env,QUEUE_NAME:queue,QUEUE_CHILD:'1',QUEUE_CRASH:crash?'1':'0',QUEUE_REQUIRE_APPROVAL:'false',
    QUEUE_POLL_MS:'200',WORKER_CONCURRENCY:'1'},windowsHide:true,stdio:['pipe','pipe','inherit']});
 const exited=new Promise<number|null>(resolve=>child.once('exit',resolve));
 child.stdin.on('error',()=>{});
 let usage:{busyMs?:number}|undefined;
 const ready=new Promise<void>((resolve,reject)=>{
  child.once('error',reject);
  child.once('exit',()=>reject(Error('Worker failed to start')));
  const lines=createInterface({input:child.stdout});
  lines.on('line',line=>{
   const data=JSON.parse(line) as {role?:string;cpu?:unknown;busyMs?:number};
   if(data.role==='worker')resolve();
   if(data.cpu)usage=data;
  });
 });
 return {ready,exited,async close(){
   if(child.exitCode===null&&!child.stdin.writableEnded)child.stdin.end('stop');
   const timeout=setTimeout(()=>child.kill(),16000);
   await exited;clearTimeout(timeout);return usage;
 }};
}
export async function benchmark(db:DB,live:boolean,n:number,count:number,crash=false){
 if(!process.env.POSTGRES_DB?.endsWith('_test')||process.env.NODE_ENV==='production'||(crash&&(live||count!==1||n!==1)))throw Error('Dedicated test database required');
 const c=WorkerConfiguration.parse({...process.env,QUEUE_NAME:'test-'+crypto.randomUUID(),QUEUE_REQUIRE_APPROVAL:'false',QUEUE_POLL_MS:200});
 const api=new JobProducer(db,c),user=actor(c),rt=new Reliability();
 const publisher=new OutboxDispatcher(db,c,rt);
 const children=Array.from({length:n},()=>launch(c.QUEUE_NAME,live,crash));
 const usage:({busyMs?:number}|undefined)[]=[];
 try{
  await Promise.all(children.map(child=>child.ready));
  const start=performance.now();
  const ids=[];
  for(let i=0;i<count;i++){
   const {id}=await api.submit(user,{objective:live?'Use calculator once to add 2 and 3. Return the numeric sum.':'Add 2 and 3, then double.',key:'trial-'+i,priority:i===1?'high':'normal'});
   ids.push(id);
  }
  await publisher.tick();
  if(crash){
   const code=await Promise.race([children[0]!.exited,delay(45000,-1,{ref:false})]);
   if(code!==86)throw Error('Crash fixture did not reach boundary');
   console.log('Worker exited at T2. Waiting for lease expiry.');
   const replacement=launch(c.QUEUE_NAME,false,false);children.push(replacement);await replacement.ready;
  }
  for(;;){
   const states=await Promise.all(ids.map(id=>api.status(user,id)));
   if(states.every(x=>terminal.has(x.status)))break;
   if(performance.now()-start>600000)throw Error('Benchmark deadline');
   await delay(600);await publisher.tick();
  }
  const elapsedMs=Math.round(performance.now()-start);
  for(const child of children)usage.push(await child.close());
  const summary=await benchmarkSummary(db,c);
  const fraction=usage.reduce((sum,record)=>sum+(record?.busyMs??0),0)/(n*elapsedMs);
  const clockSkew=summary.endToEndMs===null||summary.executionMs===null||summary.endToEndMs>elapsedMs+1000||
    (summary.waitMs??0)>elapsedMs+1000||(summary.dispatchMs??0)>elapsedMs+1000;
  return {queue:c.QUEUE_NAME,live,n,count,crash,elapsedMs,completedPerMinute:summary.completed*60000/elapsedMs,
    clockSkew,busyFraction:crash||fraction>1||usage.some(x=>x?.busyMs===undefined)?null:fraction,usage,...summary};
 }finally{
  await Promise.all(children.map(child=>child.close()));
  await publisher.queue.obliterate({force:true});await publisher.close();await rt.shutdown();
 }
}
