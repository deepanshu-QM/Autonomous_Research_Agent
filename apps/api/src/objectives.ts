import {timingSafeEqual} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {actor,JobProducer,QueueError,type Actor} from '@research/queue';
import type {Reliability} from '@research/reliability';

export interface ObjectiveRoutes{
 producer:JobProducer;
 userToken:string;
 reviewerToken:string;
 runtime:Reliability;
}
const id=z.strictObject({id:z.uuid()});
const empty=z.strictObject({});
function matches(a:string,b:string){
 const x=Buffer.from(a),y=Buffer.from(b);
 return x.length===y.length&&timingSafeEqual(x,y);
}
export function objectiveRoutes(app:FastifyInstance,options:ObjectiveRoutes){
 const {producer:p,userToken,reviewerToken,runtime}=options;
 const secret=z.string().regex(/^[a-zA-Z0-9_-]{32,128}$/);
 if(!secret.safeParse(userToken).success||!secret.safeParse(reviewerToken).success||matches(userToken,reviewerToken))throw Error('Invalid local credentials');
 function principal(req:FastifyRequest):Actor{
  const header=req.headers.authorization??'';
  if(matches(header,'Bearer '+userToken))return actor(p.config);
  if(matches(header,'Bearer '+reviewerToken))return actor(p.config,true);
  throw new QueueError(401);
 }
 function route(method:'GET'|'POST',url:string,handle:(req:FastifyRequest,user:Actor)=>Promise<unknown>){
  app.route({method,url,bodyLimit:32768,async handler(req,reply){
   try{
    const user=principal(req);
    if(!runtime.accepting)throw new QueueError(503);
    if(!url.endsWith('/events'))empty.parse(req.query);
    const data=await runtime.run(()=>runtime.observe('api',()=>handle(req,user)));
    return reply.code(url==='/objectives'||url.endsWith('/cancel')?202:200).send(data);
   }catch(e){
    const code=e instanceof QueueError?e.status:e instanceof z.ZodError?400:503;
    return reply.code(code).send({error:code===503?'unavailable':'request_rejected'});
   }
  }});
 }
 route('POST','/objectives',(req,u)=>p.submit(u,req.body));
 route('GET','/objectives/:id',(req,u)=>p.status(u,id.parse(req.params).id));
 route('GET','/objectives/:id/events',(req,u)=>p.progress(u,id.parse(req.params).id,
  z.strictObject({after:z.coerce.number().int().nonnegative().default(0)}).parse(req.query).after));
 route('POST','/objectives/:id/cancel',(req,u)=>{empty.parse(req.body??{});return p.cancel(u,id.parse(req.params).id)});
 route('GET','/objectives/:id/approvals',(req,u)=>p.approvals(u,id.parse(req.params).id));
 route('POST','/approvals/:id/decision',(req,u)=>p.decide(u,{id:id.parse(req.params).id,
  ...z.strictObject({action:z.enum(['approved','rejected','cancelled'])}).parse(req.body)}));
}
