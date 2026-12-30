CREATE TABLE "context_summaries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"version" integer NOT NULL,
	"model" text NOT NULL,
	"refs" jsonb NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "context_summaries" ADD CONSTRAINT "context_summaries_run_id_objective_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."objective_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "run_summary_scope" ON "context_summaries" USING btree ("run_id","scope");