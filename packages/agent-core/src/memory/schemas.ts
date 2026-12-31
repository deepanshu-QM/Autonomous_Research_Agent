import { z } from 'zod';
import { EmbeddingIdentitySchema } from '@research/llm';

const label = z.string().trim().regex(/^[A-Za-z0-9_.:/-]{1,160}$/);
const score = z.number().min(0).max(1);
const timestamp = z.iso.datetime();
export const MemoryTypeSchema = z.enum(['working', 'semantic', 'episodic', 'procedural']);
export const StoredType = MemoryTypeSchema.exclude(['working']);
export const MemorySourceSchema = z.enum(['user', 'execution', 'model', 'observation']);
export const MemoryScopeSchema = z.strictObject({ kind: z.enum(['user', 'workspace']), owner: label, project: label });
export const MemoryStatusSchema = z.enum(['active', 'unverified', 'superseded', 'archived', 'quarantined', 'expired', 'deleted']);
export const Verification = z.enum(['verified', 'user_asserted', 'inferred', 'uncertain']);
export const MemoryMetadataSchema = z.strictObject({
  importance: score, confidence: score, verification: Verification,
  source: MemorySourceSchema, refs: z.array(label).min(1).max(64),
  subject: label.optional(), expires: timestamp.nullable(),
});
export const Draft = MemoryMetadataSchema.extend({
  type: StoredType, content: z.string().trim().min(1).max(4000),
});
export const MemorySchema = Draft.extend({
  id: z.uuid(), scope: MemoryScopeSchema, status: MemoryStatusSchema, created: timestamp,
  accessed: timestamp.nullable(), revision: z.int().positive(), hash: z.string().length(64),
  embedding: EmbeddingIdentitySchema.nullable(),
});
export const Mode = z.enum(['lexical', 'semantic', 'hybrid']);
export const MemoryQuerySchema = z.strictObject({
  text: z.string().trim().min(1).max(4000), mode: Mode.optional(), type: StoredType.optional(),
  source: MemorySourceSchema.optional(), verification: Verification.optional(),
  since: timestamp.optional(), until: timestamp.optional(), topK: z.int().positive().max(50).optional(),
});
export const MemoryConfigSchema = z.strictObject({
  mode: Mode.default('hybrid'), topK: z.int().positive().max(50).default(5),
  candidates: z.int().positive().max(200).default(20), threshold: score.default(0.55),
  tokens: z.int().nonnegative().default(512), embeddings: z.int().nonnegative().default(24),
  extractions: z.int().min(0).max(5).default(1), consolidationLimit: z.int().min(0).max(20).default(1),
  modelExtraction: z.boolean().default(false), days: z.object({
    episodic: z.int().positive(), procedural: z.int().positive(), unverified: z.int().positive(),
  }).default({ episodic: 30, procedural: 90, unverified: 7 }),
  weights: z.strictObject({ semantic: score, lexical: score, recency: score, importance: score, confidence: score })
    .default({ semantic: .4, lexical: .25, recency: .1, importance: .15, confidence: .1 }),
}).refine(c => c.weights.lexical > 0 && c.weights.semantic > 0);
export const MemorySearchResultSchema = z.object({ memory: MemorySchema, semantic: score, lexical: score, score });
export const MemoryRetrievalResultSchema = z.object({
  results: z.array(MemorySearchResultSchema), tokens: z.int().nonnegative(), elapsedMs: z.number().nonnegative(),
});
export const MemoryExtractionResultSchema = z.object({ candidates: z.array(Draft).max(5) });
export const MemoryConsolidationResultSchema = z.object({
  kind: z.enum(['duplicate', 'related', 'conflict', 'superseded']), ids: z.array(z.uuid()),
});
export type DraftMemory = z.infer<typeof Draft>;
export type MemoryType = z.infer<typeof MemoryTypeSchema>;
export type MemorySource = z.infer<typeof MemorySourceSchema>;
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;
export type MemoryStatus = z.infer<typeof MemoryStatusSchema>;
export type MemoryMetadata = z.infer<typeof MemoryMetadataSchema>;
export type Memory = z.infer<typeof MemorySchema>;
export type MemoryQuery = z.infer<typeof MemoryQuerySchema>;
export type MemoryConfig = z.infer<typeof MemoryConfigSchema>;
export type MemorySearchResult = z.infer<typeof MemorySearchResultSchema>;
export type MemoryRetrievalResult = z.infer<typeof MemoryRetrievalResultSchema>;
export type MemoryExtractionResult = z.infer<typeof MemoryExtractionResultSchema>;
export type MemoryConsolidationResult = z.infer<typeof MemoryConsolidationResultSchema>;
