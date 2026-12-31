import {ApprovalManager,PolicyEngine,withSecurity,type SecuritySession} from '@research/security';
import {SecurityRepository,type connect} from '@research/database';
import {QueueError,type WorkerConfiguration} from './schemas.ts';
export type DB=ReturnType<typeof connect>['db'];
export type Tx=Parameters<Parameters<DB['transaction']>[0]>[0];
export const grants=['calculator:execute','text:analyze','clock:read'];
export type Actor={id:string;workspace:string;role:'owner'|'reviewer'};
export function actor(c:WorkerConfiguration,review=false):Actor{
 return {id:review?'reviewer-'+c.QUEUE_OWNER:c.QUEUE_OWNER,workspace:c.QUEUE_WORKSPACE,role:review?'reviewer':'owner'};
}
export function checkActor(c:WorkerConfiguration,user:Actor,review=false){
 const expected=actor(c,review);
 if(user.id!==expected.id||user.workspace!==expected.workspace||user.role!==expected.role)throw new QueueError(403);
}
export function session(db:DB,c:WorkerConfiguration,runId:string):SecuritySession{
 const store=new SecurityRepository(db);
 const user=actor(c);
 const review=c.QUEUE_REQUIRE_APPROVAL==='true';
 const policy=new PolicyEngine({version:review?15:14,rules:[
 {tool:'objective',effect:'allow',role:'owner',operation:'submit'},
 {tool:'objective',effect:'allow',role:'owner',operation:'execute'},
 {tool:'objective',effect:'allow',role:'owner',operation:'redrive'},
 {tool:'calculator',effect:review?'require_approval':'allow'},
 {tool:'current_datetime',effect:'allow'},{tool:'text_analyzer',effect:'allow'}]});
 return {context:{runId,principal:{id:user.id,workspace:user.workspace,roles:[user.role]},resource:{owner:user.id,workspace:user.workspace,target:'queued-objective'},
 capabilities:[...grants,'objective:run'],remaining:20},policy,approvals:new ApprovalManager(store),audit:r=>store.append(r)};
}
export async function authorized<T>(s:SecuritySession,operation:string,fn:()=>Promise<T>){
 const decision=s.policy.decide(s.context,{tool:'objective',operation,risk:'compute',enabled:true,args:{},permissions:['objective:run']});
 if(decision.effect!=='allow')throw new QueueError(403);
 return withSecurity(s,fn);
}
