CREATE TABLE "security_approvals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"key" text NOT NULL,
	"record" jsonb NOT NULL,
	"expires" timestamp with time zone NOT NULL,
	CONSTRAINT "approval_operation" UNIQUE("run_id","key")
);
--> statement-breakpoint
CREATE TABLE "security_audit" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"record" jsonb NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "security_approvals" ADD CONSTRAINT "security_approvals_run_id_objective_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."objective_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_expiry" ON "security_approvals" USING btree ("expires");--> statement-breakpoint
CREATE INDEX "security_history" ON "security_audit" USING btree ("run_id","created");