CREATE TYPE "public"."run_status" AS ENUM('pending', 'running', 'interrupted', 'completed', 'partially_completed', 'failed', 'cancelled', 'budget_exhausted', 'recovery_required');--> statement-breakpoint
CREATE TABLE "task_attempts" (
	"run_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"task" text NOT NULL,
	"key" text PRIMARY KEY NOT NULL,
	"ordinal" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_attempts_run_id_ordinal_unique" UNIQUE("run_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "checkpoints" (
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checkpoints_run_id_seq_pk" PRIMARY KEY("run_id","seq")
);
--> statement-breakpoint
CREATE TABLE "task_dependencies" (
	"run_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"task" text NOT NULL,
	"parent" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_dependencies_run_id_revision_task_parent_pk" PRIMARY KEY("run_id","revision","task","parent")
);
--> statement-breakpoint
CREATE TABLE "execution_events" (
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "execution_events_run_id_seq_pk" PRIMARY KEY("run_id","seq")
);
--> statement-breakpoint
CREATE TABLE "agent_messages" (
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempt" text NOT NULL,
	CONSTRAINT "agent_messages_run_id_seq_pk" PRIMARY KEY("run_id","seq")
);
--> statement-breakpoint
CREATE TABLE "tool_executions" (
	"key" text PRIMARY KEY NOT NULL,
	"attempt" text NOT NULL,
	"status" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan_revisions" (
	"run_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"plan" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_revisions_run_id_revision_pk" PRIMARY KEY("run_id","revision")
);
--> statement-breakpoint
CREATE TABLE "objective_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"objective" text NOT NULL,
	"status" "run_status" NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"owner" uuid,
	"lease" timestamp with time zone,
	"head" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"run_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"task" text NOT NULL,
	"definition" jsonb NOT NULL,
	"status" text NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tasks_run_id_revision_task_pk" PRIMARY KEY("run_id","revision","task")
);
--> statement-breakpoint
ALTER TABLE "task_attempts" ADD CONSTRAINT "task_attempts_run_id_objective_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."objective_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_attempts" ADD CONSTRAINT "task_attempts_run_id_revision_task_tasks_run_id_revision_task_fk" FOREIGN KEY ("run_id","revision","task") REFERENCES "public"."tasks"("run_id","revision","task") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkpoints" ADD CONSTRAINT "checkpoints_run_id_objective_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."objective_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_run_id_objective_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."objective_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_run_id_revision_task_tasks_run_id_revision_task_fk" FOREIGN KEY ("run_id","revision","task") REFERENCES "public"."tasks"("run_id","revision","task") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_run_id_revision_parent_tasks_run_id_revision_task_fk" FOREIGN KEY ("run_id","revision","parent") REFERENCES "public"."tasks"("run_id","revision","task") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_events" ADD CONSTRAINT "execution_events_run_id_objective_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."objective_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_run_id_objective_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."objective_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_attempt_task_attempts_key_fk" FOREIGN KEY ("attempt") REFERENCES "public"."task_attempts"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_executions" ADD CONSTRAINT "tool_executions_attempt_task_attempts_key_fk" FOREIGN KEY ("attempt") REFERENCES "public"."task_attempts"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_revisions" ADD CONSTRAINT "plan_revisions_run_id_objective_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."objective_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_run_id_objective_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."objective_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_run_id_revision_plan_revisions_run_id_revision_fk" FOREIGN KEY ("run_id","revision") REFERENCES "public"."plan_revisions"("run_id","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attempt_operations" ON "tool_executions" USING btree ("attempt");--> statement-breakpoint
CREATE INDEX "run_queue" ON "objective_runs" USING btree ("status","lease");--> statement-breakpoint
CREATE INDEX "recent_runs" ON "objective_runs" USING btree ("updated");