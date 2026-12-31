CREATE TABLE "experiment_metrics" (
	"experiment" uuid PRIMARY KEY NOT NULL,
	"payload" jsonb NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "experiment_configurations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"experiment" uuid NOT NULL,
	"name" text NOT NULL,
	"payload" jsonb NOT NULL,
	CONSTRAINT "experiment_configurations_experiment_name_unique" UNIQUE("experiment","name")
);
--> statement-breakpoint
CREATE TABLE "evaluation_datasets" (
	"hash" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"version" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "evaluation_datasets_name_version_unique" UNIQUE("name","version")
);
--> statement-breakpoint
CREATE TABLE "evaluation_experiments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"dataset" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_evaluation_results" (
	"run" uuid PRIMARY KEY NOT NULL,
	"objective" uuid,
	"payload" jsonb NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "evaluation_scores" (
	"run" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"payload" jsonb NOT NULL,
	CONSTRAINT "evaluation_scores_run_ordinal_pk" PRIMARY KEY("run","ordinal")
);
--> statement-breakpoint
CREATE TABLE "evaluation_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"configuration" uuid NOT NULL,
	"task" text NOT NULL,
	"trial" integer NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "evaluation_runs_configuration_task_trial_unique" UNIQUE("configuration","task","trial")
);
--> statement-breakpoint
ALTER TABLE "experiment_metrics" ADD CONSTRAINT "experiment_metrics_experiment_evaluation_experiments_id_fk" FOREIGN KEY ("experiment") REFERENCES "public"."evaluation_experiments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "experiment_configurations" ADD CONSTRAINT "experiment_configurations_experiment_evaluation_experiments_id_fk" FOREIGN KEY ("experiment") REFERENCES "public"."evaluation_experiments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evaluation_experiments" ADD CONSTRAINT "evaluation_experiments_dataset_evaluation_datasets_hash_fk" FOREIGN KEY ("dataset") REFERENCES "public"."evaluation_datasets"("hash") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_evaluation_results" ADD CONSTRAINT "task_evaluation_results_run_evaluation_runs_id_fk" FOREIGN KEY ("run") REFERENCES "public"."evaluation_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_evaluation_results" ADD CONSTRAINT "task_evaluation_results_objective_objective_runs_id_fk" FOREIGN KEY ("objective") REFERENCES "public"."objective_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evaluation_scores" ADD CONSTRAINT "evaluation_scores_run_task_evaluation_results_run_fk" FOREIGN KEY ("run") REFERENCES "public"."task_evaluation_results"("run") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evaluation_runs" ADD CONSTRAINT "evaluation_runs_configuration_experiment_configurations_id_fk" FOREIGN KEY ("configuration") REFERENCES "public"."experiment_configurations"("id") ON DELETE no action ON UPDATE no action;