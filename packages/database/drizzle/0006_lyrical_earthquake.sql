CREATE TABLE "job_attempts" (
	"run_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"worker" uuid NOT NULL,
	"fence" uuid NOT NULL,
	"started" timestamp with time zone DEFAULT now() NOT NULL,
	"ended" timestamp with time zone,
	"category" text,
	"result" text,
	CONSTRAINT "job_attempts_run_id_attempt_pk" PRIMARY KEY("run_id","attempt")
);
--> statement-breakpoint
CREATE TABLE "job_history" (
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"type" text NOT NULL,
	"task" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_history_run_id_seq_pk" PRIMARY KEY("run_id","seq")
);
--> statement-breakpoint
CREATE TABLE "inference_slots" (
	"name" text PRIMARY KEY NOT NULL,
	"holder" uuid NOT NULL,
	"expires" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"queue" text NOT NULL,
	"workspace" text NOT NULL,
	"principal" text NOT NULL,
	"key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"priority" integer NOT NULL,
	"status" text NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	"updated" timestamp with time zone DEFAULT now() NOT NULL,
	"due" timestamp with time zone NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"cancel" boolean DEFAULT false NOT NULL,
	"worker" uuid,
	"fence" uuid,
	"heartbeat" timestamp with time zone,
	"trace" text,
	"eventCount" integer DEFAULT 0 NOT NULL,
	"cursor" integer DEFAULT 0 NOT NULL,
	"tools" integer DEFAULT 0 NOT NULL,
	"policy" integer NOT NULL,
	CONSTRAINT "agent_job_key" UNIQUE("queue","workspace","principal","key")
);
--> statement-breakpoint
CREATE TABLE "job_dead_letters" (
	"run_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"category" text NOT NULL,
	"lastError" text NOT NULL,
	"checkpoint" integer NOT NULL,
	"failed" timestamp with time zone DEFAULT now() NOT NULL,
	"eligible" boolean NOT NULL,
	"redriven" timestamp with time zone,
	CONSTRAINT "job_dead_letters_run_id_attempt_pk" PRIMARY KEY("run_id","attempt")
);
--> statement-breakpoint
CREATE TABLE "job_outbox" (
	"run_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	"published" timestamp with time zone,
	"checked" timestamp with time zone,
	"trace" text,
	CONSTRAINT "job_outbox_run_id_generation_pk" PRIMARY KEY("run_id","generation")
);
--> statement-breakpoint
CREATE TABLE "agent_workers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"queue" text NOT NULL,
	"capabilities" jsonb NOT NULL,
	"active" integer NOT NULL,
	"concurrency" integer NOT NULL,
	"state" text NOT NULL,
	"heartbeat" timestamp with time zone DEFAULT now() NOT NULL,
	"metrics" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "job_attempts" ADD CONSTRAINT "job_attempts_run_id_agent_jobs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_history" ADD CONSTRAINT "job_history_run_id_agent_jobs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_id_objective_runs_id_fk" FOREIGN KEY ("id") REFERENCES "public"."objective_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_dead_letters" ADD CONSTRAINT "job_dead_letters_run_id_agent_jobs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_outbox" ADD CONSTRAINT "job_outbox_run_id_agent_jobs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_state" ON "agent_jobs" USING btree ("queue","status","updated");--> statement-breakpoint
CREATE INDEX "dispatch_pending" ON "job_outbox" USING btree ("checked","published");