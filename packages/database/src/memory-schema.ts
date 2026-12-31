import { sql } from 'drizzle-orm';
import { pgTable, uuid, text, integer, jsonb, timestamp, primaryKey, index, uniqueIndex, customType, check } from 'drizzle-orm/pg-core';

const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => 'vector', toDriver: v => JSON.stringify(v), fromDriver: v => JSON.parse(v) as number[],
});
const time = () => timestamp({ mode: 'string', withTimezone: true });
export const memories = pgTable('memories', {
  id: uuid().primaryKey(), kind: text().notNull(), owner: text().notNull(), project: text().notNull(),
  type: text().notNull(), content: text(), hash: text(), status: text().notNull(),
  source: text().notNull(), verification: text().notNull(), revision: integer().notNull(),
  created: time().notNull(), accessed: time(), expires: time(), payload: jsonb(),
}, t => [
  index('memory_scope').on(t.kind, t.owner, t.project, t.status, t.expires),
  uniqueIndex('live_memory_hash').on(t.kind, t.owner, t.project, t.type, t.hash)
    .where(sql`status in ('active','unverified')`),
  index('memory_fts').using('gin', sql`to_tsvector('simple', coalesce(content,''))`),
]);
const memoryId = () => uuid('memory_id').notNull().references(() => memories.id);
export const embeddings = pgTable('memory_embeddings', {
  memoryId: memoryId().primaryKey(), model: text().notNull(), version: text().notNull(),
  dimensions: integer().notNull(), embedding: vector().notNull(),
}, t => [check('matching_dimensions', sql`vector_dims(${t.embedding}) = ${t.dimensions}`)]);
export const sources = pgTable('memory_sources', {
  memoryId: memoryId(), reference: text().notNull(),
}, t => [primaryKey({ columns: [t.memoryId, t.reference] })]);
export const relationships = pgTable('memory_relationships', {
  memoryId: memoryId(), target: uuid().notNull().references(() => memories.id), kind: text().notNull(),
  created: time().defaultNow().notNull(),
}, t => [primaryKey({ columns: [t.memoryId, t.target, t.kind] })]);
export const retrievals = pgTable('memory_retrievals', {
  id: uuid().defaultRandom().primaryKey(), memoryId: memoryId(), mode: text().notNull(),
  signals: jsonb().notNull(), created: time().defaultNow().notNull(),
}, t => [index('memory_access_log').on(t.memoryId, t.created)]);
export const revisions = pgTable('memory_revisions', {
  memoryId: memoryId(), revision: integer().notNull(), created: time().defaultNow().notNull(), payload: jsonb().notNull(),
}, t => [primaryKey({ columns: [t.memoryId, t.revision] })]);
