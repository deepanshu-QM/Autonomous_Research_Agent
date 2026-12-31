import {z} from 'zod';
const id=z.uuid(),count=z.int().nonnegative(),positive=z.int().positive();
export const JobStatus=z.enum(['pending_dispatch','queued','running','waiting_for_approval','retry_scheduled','interrupted','completed','partially_completed','failed','cancelled','recovery_required','budget_exhausted']);
export const JobPriority=z.enum(['critical','high','normal','low']);
export const priorities={critical:1,high:5,normal:10,low:20};
export const JobConfiguration=z.strictObject({objective:z.string().trim().min(1).max(8000),key:z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),priority:JobPriority.default('normal'),delayMs:count.max(600000).default(0)});
export const AgentJobPayload=z.strictObject({objectiveId:id,generation:positive,trace:z.string().regex(/^[a-f0-9]{32}-[a-f0-9]{16}-[01]$/).optional()});
export const AgentJob=z.object({id,status:JobStatus});
export const JobResult=AgentJob.extend({attempts:count,cancellationRequested:z.boolean(),answer:z.string().nullable()});
export const JobFailure=z.strictObject({category:z.string(),retryable:z.boolean()});
export const WorkerState=z.enum(['healthy','draining','stopped','unavailable']);
export const WorkerHeartbeat=z.object({id,active:count,concurrency:positive,capabilities:z.array(z.string()),state:WorkerState,heartbeat:z.date()});
export const ExecutionLease=z.object({id,worker:id,fence:id,lease:z.date(),heartbeat:z.date()});
export const JobEvent=z.object({runId:id,seq:positive,type:z.string(),task:z.string().nullable(),at:z.date()});
export const DeadLetterRecord=z.object({runId:id,attempt:count,category:z.string(),checkpoint:count,failed:z.date(),eligible:z.boolean(),lastError:z.string(),redriven:z.date().nullable()});
export const QueueMetrics=z.object({pending:count,active:count,completed:count,failed:count,delayed:count,waitMs:count.nullable(),executionMs:count.nullable(),heartbeatFailures:count,leaseConflicts:count,duplicates:count,stalled:count,recoveries:count,deadLetters:count,dispatchMs:count.nullable(),endToEndMs:count.nullable(),utilization:z.number().min(0).max(1)});
const label=z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
export const WorkerConfiguration=z.object({
 REDIS_HOST:z.enum(['localhost','127.0.0.1']).default('127.0.0.1'),REDIS_PORT:z.coerce.number().int().min(1).max(65535).default(56379),
 QUEUE_NAME:label.default('objectives'),QUEUE_OWNER:label.default('developer'),QUEUE_WORKSPACE:label.default('local'),
 QUEUE_REQUIRE_APPROVAL:z.enum(['true','false']).default('false'),WORKER_CONCURRENCY:z.coerce.number().int().min(1).max(8).default(1),
 WORKER_HEARTBEAT_MS:z.coerce.number().int().min(250).max(30000).default(3000),
 WORKER_EXPIRY_MS:z.coerce.number().int().min(1000).max(180000).default(15000),
 QUEUE_POLL_MS:z.coerce.number().int().min(100).max(10000).default(1000)
}).refine(c=>c.WORKER_EXPIRY_MS>=3*c.WORKER_HEARTBEAT_MS);
export type AgentJob=z.infer<typeof AgentJob>;
export type AgentJobPayload=z.infer<typeof AgentJobPayload>;
export type JobStatus=z.infer<typeof JobStatus>;
export type JobPriority=z.infer<typeof JobPriority>;
export type JobConfiguration=z.infer<typeof JobConfiguration>;
export type JobResult=z.infer<typeof JobResult>;
export type JobFailure=z.infer<typeof JobFailure>;
export type WorkerConfiguration=z.infer<typeof WorkerConfiguration>;
export type WorkerState=z.infer<typeof WorkerState>;
export type ExecutionLease=z.infer<typeof ExecutionLease>;
export type WorkerHeartbeat=z.infer<typeof WorkerHeartbeat>;
export type JobEvent=z.infer<typeof JobEvent>;
export type DeadLetterRecord=z.infer<typeof DeadLetterRecord>;
export type QueueMetrics=z.infer<typeof QueueMetrics>;
export const terminal=new Set(['completed','partially_completed','cancelled','failed','recovery_required','budget_exhausted']);
export function deliveryId(id:string,generation:number){return id+'-'+generation}
export class QueueError extends Error{constructor(readonly status:number){super('Job request rejected')}}
