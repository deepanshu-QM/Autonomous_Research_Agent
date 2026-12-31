import {pgTable,uuid,text,jsonb,index,unique,timestamp,integer,boolean,primaryKey} from 'drizzle-orm/pg-core';
import {runs} from './schema.ts';
const date=()=>timestamp({withTimezone:true,mode:'date'});
export const jobs=pgTable('agent_jobs',{
 id:uuid().primaryKey().references(()=>runs.id),queue:text().notNull(),workspace:text().notNull(),principal:text().notNull(),
 key:text().notNull(),fingerprint:text().notNull(),priority:integer().notNull(),status:text().notNull(),
 created:date().defaultNow().notNull(),updated:date().defaultNow().notNull(),due:date().notNull(),
 generation:integer().default(1).notNull(),failures:integer().default(0).notNull(),attempts:integer().default(0).notNull(),
 cancel:boolean().default(false).notNull(),worker:uuid(),fence:uuid(),heartbeat:date(),trace:text(),eventCount:integer().default(0).notNull(),
 cursor:integer().default(0).notNull(),tools:integer().default(0).notNull(),policy:integer().notNull()
},t=>[unique('agent_job_key').on(t.queue,t.workspace,t.principal,t.key),index('job_state').on(t.queue,t.status,t.updated)]);
const jobId=()=>uuid('run_id').notNull().references(()=>jobs.id);
export const outbox=pgTable('job_outbox',{
 runId:jobId(),generation:integer().notNull(),created:date().defaultNow().notNull(),published:date(),checked:date(),trace:text()
},t=>[primaryKey({columns:[t.runId,t.generation]}),index('dispatch_pending').on(t.checked,t.published)]);
export const history=pgTable('job_history',{
 runId:jobId(),seq:integer().notNull(),type:text().notNull(),task:text(),at:date().defaultNow().notNull()
},t=>[primaryKey({columns:[t.runId,t.seq]})]);
export const deliveries=pgTable('job_attempts',{
 runId:jobId(),attempt:integer().notNull(),worker:uuid().notNull(),fence:uuid().notNull(),
 started:date().defaultNow().notNull(),ended:date(),category:text(),result:text()
},t=>[primaryKey({columns:[t.runId,t.attempt]})]);
export const letters=pgTable('job_dead_letters',{
 runId:jobId(),attempt:integer().notNull(),category:text().notNull(),lastError:text().notNull(),checkpoint:integer().notNull(),
 failed:date().defaultNow().notNull(),eligible:boolean().notNull(),redriven:date()
},t=>[primaryKey({columns:[t.runId,t.attempt]})]);
export const workers=pgTable('agent_workers',{
 id:uuid().primaryKey(),queue:text().notNull(),capabilities:jsonb().$type<string[]>().notNull(),active:integer().notNull(),
 concurrency:integer().notNull(),state:text().notNull(),heartbeat:date().defaultNow().notNull(),metrics:jsonb().notNull()
});
export const inferenceSlots=pgTable('inference_slots',{name:text().primaryKey(),holder:uuid().notNull(),expires:date().notNull()});
