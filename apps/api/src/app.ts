import {objectiveRoutes,type ObjectiveRoutes} from './objectives.ts';
import Fastify from 'fastify';

export function buildApp(check?:()=>Promise<{ready:boolean;dependencies:unknown[]}>,routes?:ObjectiveRoutes) {
  const app = Fastify();
  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/health/ready',async(_,reply)=>{
    const result=check?await check():{ready:false,dependencies:[]};
    if(!result.ready)reply.code(503);
    return result;
  });
  app.get('/health/live',async()=>({status:'ok'}));
  if(routes)objectiveRoutes(app,routes);
  return app;
}
