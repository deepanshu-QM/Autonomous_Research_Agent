import {setTimeout as wait} from 'node:timers/promises';
import {eq,and,sql} from 'drizzle-orm';
import {inferenceSlots} from '@research/database';
import {ReliabilityError,type SharedAdmission} from '@research/reliability';
import type {DB} from './access.ts';

// One independent slot for the local Ollama instance across all queues on this database.
export function sharedInference(db:DB):SharedAdmission{
 return async(signal,work)=>{
  const holder=crypto.randomUUID(),name='local-ollama';
  const expires=sql`clock_timestamp()+interval '120 seconds'`;
  const live=and(eq(inferenceSlots.name,name),eq(inferenceSlots.holder,holder));
  for(;;){
   signal.throwIfAborted();
   const rows=await db.insert(inferenceSlots).values({name,holder,expires})
     .onConflictDoUpdate({target:inferenceSlots.name,set:{holder,expires},setWhere:sql`${inferenceSlots.expires}<=clock_timestamp()`}).returning();
   if(rows.length)break;
   await wait(100,undefined,{signal});
  }
  const lost=new AbortController();
  const lease=AbortSignal.any([signal,lost.signal]);
  const timer=setInterval(()=>{
   void db.update(inferenceSlots).set({expires}).where(and(live,sql`${inferenceSlots.expires}>clock_timestamp()`))
    .returning().then(rows=>{if(!rows.length)lost.abort(new ReliabilityError('database'))},()=>lost.abort(new ReliabilityError('database')));
  },8000);
  try{
    lease.throwIfAborted();
    const result=await work(lease);
    lease.throwIfAborted();
    return result;
  }finally{
    clearInterval(timer);
    await db.delete(inferenceSlots).where(live);
  }
 };
}
