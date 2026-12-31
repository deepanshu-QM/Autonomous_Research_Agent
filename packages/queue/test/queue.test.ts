import {it,expect} from 'vitest';
import {AgentJobPayload,JobConfiguration,WorkerConfiguration,backoff,canTransition,deliveryId,priorities,checkActor,actor} from '../src/index.ts';
const payload={objectiveId:crypto.randomUUID(),generation:1};
it.each([{permissions:['all']},{objective:'prompt'},{credential:'secret'},{generation:0},{trace:'payload'},{owner:'admin'}])('rejects invalid routing or authority fields',extra=>{
 expect(AgentJobPayload.safeParse({...payload,...extra}).success).toBe(false);
});
it('stabilizes delivery ids within a generation',()=>{
 expect(deliveryId(payload.objectiveId,1)).toBe(deliveryId(payload.objectiveId,1));
 expect(deliveryId(payload.objectiveId,2)).not.toBe(deliveryId(payload.objectiveId,1));
});
it('validates priorities, limits and strict submission metadata',()=>{
 expect(priorities.high).toBeLessThan(priorities.low);
 const req={key:'key',objective:'research'};
 expect(JobConfiguration.parse(req).priority).toBe('normal');
 for(const patch of [{principal:'owner'},{delayMs:-1},{key:''},{objective:' '},{priority:0}])
  expect(JobConfiguration.safeParse({...req,...patch}).success).toBe(false);
});
it('requires isolated local configuration and viable heartbeat periods',()=>{
 expect(WorkerConfiguration.parse({}).WORKER_CONCURRENCY).toBe(1);
 for(const patch of [{REDIS_HOST:'0.0.0.0'},{QUEUE_NAME:'invalid:name'},{WORKER_CONCURRENCY:0},{WORKER_EXPIRY_MS:2000}])
  expect(WorkerConfiguration.safeParse(patch).success).toBe(false);
});
it('bounds exponential jitter deterministically',()=>{
 expect(backoff(0,()=>0)).toBe(500);
 expect(backoff(1,()=>0)).toBe(1000);
 expect(backoff(500,()=>0.99)).toBeLessThan(30000);
});
it('separates reviewers from owner access',()=>{
 const c=WorkerConfiguration.parse({});
 expect(()=>checkActor(c,actor(c,true))).toThrow();
 expect(()=>checkActor(c,actor(c),true)).toThrow();
 expect(()=>checkActor(c,{...actor(c),workspace:'other'})).toThrow();
});

it('prevents terminal rewrites and keeps approval continuations explicit',()=>{
 expect(canTransition('completed','running')).toBe(false);
 expect(canTransition('cancelled','queued')).toBe(false);
 expect(canTransition('waiting_for_approval','running')).toBe(false);
 expect(canTransition('waiting_for_approval','pending_dispatch')).toBe(true);
 expect(canTransition('recovery_required','queued')).toBe(false);
});
