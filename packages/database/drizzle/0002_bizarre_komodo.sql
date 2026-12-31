CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
CREATE TABLE "memory_embeddings" (
	"memory_id" uuid PRIMARY KEY NOT NULL,
	"model" text NOT NULL,
	"version" text NOT NULL,
	"dimensions" integer NOT NULL,
	"embedding" vector NOT NULL,
	CONSTRAINT "matching_dimensions" CHECK (vector_dims("memory_embeddings"."embedding") = "memory_embeddings"."dimensions")
);
--> statement-breakpoint
CREATE TABLE "memories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"owner" text NOT NULL,
	"project" text NOT NULL,
	"type" text NOT NULL,
	"content" text,
	"hash" text,
	"status" text NOT NULL,
	"source" text NOT NULL,
	"verification" text NOT NULL,
	"revision" integer NOT NULL,
	"created" timestamp with time zone NOT NULL,
	"accessed" timestamp with time zone,
	"expires" timestamp with time zone,
	"payload" jsonb
);
--> statement-breakpoint
CREATE TABLE "memory_relationships" (
	"memory_id" uuid NOT NULL,
	"target" uuid NOT NULL,
	"kind" text NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_relationships_memory_id_target_kind_pk" PRIMARY KEY("memory_id","target","kind")
);
--> statement-breakpoint
CREATE TABLE "memory_retrievals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"memory_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"signals" jsonb NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memory_revisions" (
	"memory_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	"payload" jsonb NOT NULL,
	CONSTRAINT "memory_revisions_memory_id_revision_pk" PRIMARY KEY("memory_id","revision")
);
--> statement-breakpoint
CREATE TABLE "memory_sources" (
	"memory_id" uuid NOT NULL,
	"reference" text NOT NULL,
	CONSTRAINT "memory_sources_memory_id_reference_pk" PRIMARY KEY("memory_id","reference")
);
--> statement-breakpoint
ALTER TABLE "memory_embeddings" ADD CONSTRAINT "memory_embeddings_memory_id_memories_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_relationships" ADD CONSTRAINT "memory_relationships_memory_id_memories_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_relationships" ADD CONSTRAINT "memory_relationships_target_memories_id_fk" FOREIGN KEY ("target") REFERENCES "public"."memories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_retrievals" ADD CONSTRAINT "memory_retrievals_memory_id_memories_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_revisions" ADD CONSTRAINT "memory_revisions_memory_id_memories_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_sources" ADD CONSTRAINT "memory_sources_memory_id_memories_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_scope" ON "memories" USING btree ("kind","owner","project","status","expires");--> statement-breakpoint
CREATE UNIQUE INDEX "live_memory_hash" ON "memories" USING btree ("kind","owner","project","type","hash") WHERE status in ('active','unverified');--> statement-breakpoint
CREATE INDEX "memory_fts" ON "memories" USING gin (to_tsvector('simple', coalesce(content,'')));--> statement-breakpoint
CREATE INDEX "memory_access_log" ON "memory_retrievals" USING btree ("memory_id","created");