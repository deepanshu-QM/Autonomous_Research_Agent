import {connect} from '@research/database';
import {AgentWorker,OutboxDispatcher,WorkerConfiguration} from '@research/queue';
import {Reliability,reliabilityConfig} from '@research/reliability';
import {ToolRegistry,ToolDispatcher,calculator,textAnalyzer,currentDateTime} from '@research/tools';
import {contextConfig} from '@research/agent-core';
import {LLMGateway,OllamaProvider,loadConfig} from '@research/llm';
import {scenario} from '@research/evaluation';

const env=process.env,c=WorkerConfiguration.parse(env);
const dispatch=process.argv[2]==='dispatch';
const mock=process.argv[2]==='fixture';
if(mock&&(env.NODE_ENV==='production'||!env.POSTGRES_DB?.endsWith('_test')||!c.QUEUE_NAME.startsWith('test-')))throw Error('Dedicated test queue required');
const db=connect(env);
const runtime=new Reliability(reliabilityConfig(env));
const registry=new ToolRegistry();
for(const register of [()=>registry.register(calculator),()=>registry.register(textAnalyzer),()=>registry.register(currentDateTime)])register();
const dispatcher=new ToolDispatcher(registry);
const ctx=contextConfig(env);
const cfg=mock||dispatch?undefined:loadConfig(env);
const worker=dispatch?undefined:new AgentWorker(db.db,c,runtime,()=>{
 const provider=cfg?new OllamaProvider({...cfg,maxOutputTokens:ctx.profile.maxGenerationTokens,contextWindow:ctx.profile.contextWindow}):scenario('success');
 return {dispatcher,...(mock&&env.QUEUE_CRASH==='1'?{onEvent:(e:{type:string;taskId?:string|undefined})=>{
   if(e.type==='task.scheduled'&&e.taskId==='T2')process.exit(86)
 }}:{}),context:{config:ctx},gateway:new LLMGateway(provider,cfg?.timeoutMs??10000)};
},!mock);
const publisher=dispatch?new OutboxDispatcher(db.db,c,runtime):undefined;
let stopping=false;
let timer:ReturnType<typeof setTimeout>|undefined;
async function tick(){
 if(stopping)return;
 try{await publisher?.tick()}catch{runtime.event('dispatch','failure','unknown')}
 if(!stopping)timer=setTimeout(()=>void tick(),c.QUEUE_POLL_MS);
}
async function shutdown(){
 if(stopping)return;
 stopping=true;clearTimeout(timer);
 const hard=setTimeout(()=>process.exit(1),runtime.config.timeouts.shutdown+4000);
 try{
  if(worker)await worker.close();
  else await runtime.shutdown(async()=>publisher?.close());
  await db.close();
  if(env.QUEUE_CHILD==='1')console.log(JSON.stringify({cpu:process.cpuUsage(),rss:process.memoryUsage().rss,busyMs:worker?.metrics.busyMs}));
  clearTimeout(hard);
 }catch{process.exitCode=1}
}
process.once('SIGINT',()=>void shutdown());
process.once('SIGTERM',()=>void shutdown());
if(env.QUEUE_CHILD==='1')process.stdin.once('data',()=>{process.stdin.pause();void shutdown()});
try{
 await db.health();
 if(worker)await worker.start();else void tick();
 console.log(JSON.stringify({role:dispatch?'dispatcher':'worker',id:worker?.id,queue:c.QUEUE_NAME}));
}catch{console.error('Worker initialization failed');process.exitCode=1;await shutdown()}
