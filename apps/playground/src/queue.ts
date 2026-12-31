import {connect} from '@research/database';
import {actor,JobProducer,WorkerConfiguration,metrics,listWorkers,deadLetters,QueueError} from '@research/queue';
import {z} from 'zod';
import {benchmark} from './queue-benchmark.ts';

const [cmd,arg,extra,more]=process.argv.slice(2);
const config=WorkerConfiguration.parse(process.env),db=connect(process.env);
const producer=new JobProducer(db.db,config),owner=actor(config);
async function main(){
 switch(cmd){
  case 'benchmark':case 'crash':return benchmark(db.db,arg==='live',z.coerce.number().int().min(1).max(3).parse(extra??1),
    z.coerce.number().int().min(1).max(20).parse(more??(cmd==='crash'?1:2)),cmd==='crash');
  case 'drill':{
    if(!process.env.POSTGRES_DB?.endsWith('_test')||process.env.NODE_ENV==='production')throw Error('Test database required');
    const local={...config,QUEUE_NAME:'test-'+crypto.randomUUID()};
    const api=new JobProducer(db.db,local);
    const {DeliveryRepository,deliveryId,AgentWorker}=await import('@research/queue');
    const {Reliability}=await import('@research/reliability');
    const {id}=await api.submit(owner,{objective:'Synthetic transport outage',key:'demo'});
    const worker=new AgentWorker(db.db,local,new Reliability(),()=>{throw Error('duplicate reached execution')});
    try{
     const repo=new DeliveryRepository(db.db,local,{objectiveId:id,generation:1},worker.id);
     const lease=crypto.randomUUID();
     const claim=await repo.claim(id,lease);
     await worker.process({objectiveId:id,generation:1},deliveryId(id,1));
     await repo.release({id,owner:lease,version:claim.version},'interrupted',{code:'PERMISSION_DENIED'});
     return {duplicateSkipped:worker.metrics.duplicates,letters:await deadLetters(db.db,local),events:await api.progress(owner,id)};
    }finally{await worker.close()}
  }
  case 'workers':return listWorkers(db.db,config);
  case 'dead-letter':return deadLetters(db.db,config);
  case 'metrics':return metrics(db.db,config);
  case 'submit':return producer.submit(owner,{key:process.argv[6]??crypto.randomUUID(),objective:arg,priority:extra,delayMs:Number(more??0)});
  case 'demo':return Promise.all(['normal','high','low'].map((priority,i)=>producer.submit(owner,
    {key:crypto.randomUUID(),objective:'Use calculator to add 2 and '+(3+i),priority,delayMs:i===2?5000:0})));
 }
 const id=z.uuid().parse(arg);
 switch(cmd){
  case 'status':return producer.status(owner,id);
  case 'events':return producer.progress(owner,id,z.coerce.number().int().nonnegative().parse(extra??0));
  case 'cancel':return producer.cancel(owner,id);
  case 'approvals':return producer.approvals(owner,id);
  case 'redrive':return producer.redrive(owner,id);
  case 'approve':case 'reject':
    if(process.env.NODE_ENV==='production')throw Error('Development only');
    return producer.decide(actor(config,true),{id,action:cmd==='approve'?'approved':'rejected'});
  default:throw Error('Invalid command');
 }
}
try{console.log(JSON.stringify(await main(),null,2))}
catch(e){console.error('Queue operation failed',e instanceof QueueError?e.status:e instanceof Error&&['Worker failed to start','Benchmark deadline','Crash fixture did not reach boundary'].includes(e.message)?e.message:e instanceof Error?e.name:'unknown');process.exitCode=1}
finally{await db.close()}
