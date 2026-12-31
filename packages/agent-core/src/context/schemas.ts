import { z } from 'zod';
import type { ToolMessage } from '@research/llm';

const count = z.int().nonnegative();
const positive = z.int().positive();
const strings = z.array(z.string());
export const ModelContextProfileSchema = z.strictObject({
  model: z.string().trim().min(1), contextWindow: positive, maxGenerationTokens: positive,
  reservedOutputTokens: positive, safetyMargin: count, overhead: count.default(48),
  strategy: z.enum(['bytes', 'model']).default('bytes'),
}).refine(p => p.reservedOutputTokens >= p.maxGenerationTokens &&
  p.reservedOutputTokens + p.safetyMargin < p.contextWindow, 'Invalid generation reserve or window');
export const ContextConfigSchema = z.strictObject({
  profile: ModelContextProfileSchema,
  strategy: z.enum(['full', 'sliding', 'priority', 'compressed']).default('compressed'),
  recentGroups: positive.default(4), observationBytes: positive.default(1024),
  summary: z.enum(['off', 'extract', 'model']).default('off'),
});
export const ContextSourceSchema = z.enum(['instructions', 'objective', 'task', 'dependency', 'history',
  'memory', 'observation', 'summary', 'plan', 'budget', 'evidence']);
export const ContextPrioritySchema = z.enum(['mandatory', 'high', 'medium', 'low']);
const common = { content: z.string() };
const message: z.ZodType<ToolMessage> = z.union([
  z.strictObject({ ...common, role: z.literal('assistant'), toolCalls: z.array(z.strictObject({
    name: z.string().min(1), arguments: z.json(), id: z.string().optional(),
  })).min(1) }),
  z.strictObject({ ...common, role: z.enum(['user', 'system', 'assistant']) }),
  z.strictObject({ ...common, role: z.literal('tool'), name: z.string().min(1), id: z.string().optional() }),
]).transform(m => m as ToolMessage);
export const ContextItemSchema = z.strictObject({
  id: z.string().min(1), source: ContextSourceSchema, priority: ContextPrioritySchema,
  messages: z.array(message).min(1), taskId: z.string().optional(), refs: strings.default([]),
});
export const ContextWindowSchema = z.object({ capacity: positive, reserve: positive, margin: count });
export const ContextBudgetSchema = ContextWindowSchema.extend({ available: positive, overhead: count });
export const TokenEstimateSchema = z.object({ tokens: count, strategy: z.enum(['bytes', 'model']) });
export const ContextRequestSchema = z.strictObject({
  items: z.array(ContextItemSchema), requiredDependencies: strings.default([]),
  taskId: z.string().optional(), schemas: z.json().optional(), scope: z.string().default('local'),
});
export const ContextSelectionResultSchema = z.object({ selected: z.array(ContextItemSchema), omitted: strings });
export const CompressionResultSchema = z.object({ items: z.array(ContextItemSchema), changed: strings });
export const ContextSummarySchema = z.strictObject({
  id: z.uuid(), version: z.literal(1), createdAt: z.iso.datetime(), model: z.string().min(1),
  scope: z.string(), objective: z.string().min(1), verifiedFacts: strings, completedTasks: strings,
  decisions: strings, failedAttempts: strings, unresolved: strings, constraints: strings,
  refs: strings.min(1), derived: z.literal(true),
});
export const ContextMetricsSchema = z.object({
  phase: z.string(), estimatedBefore: count, estimatedAfter: count, actualInput: count.optional(),
  output: count.optional(), estimationError: z.int().optional(), compressionRatio: z.number(),
  utilization: z.number(), selected: strings, omitted: strings, changed: strings,
  summaryCalls: count, summaryMs: z.number().nonnegative(), assemblyMs: z.number().nonnegative(),
  overflow: z.boolean(),
});
export const ContextAssemblyResultSchema = z.object({
  messages: z.array(message), metrics: ContextMetricsSchema, budget: ContextBudgetSchema,
  summary: ContextSummarySchema.optional(),
});
