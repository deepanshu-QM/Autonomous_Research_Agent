import type { z } from 'zod';
import type * as s from './schemas.ts';

export type ModelContextProfile = z.infer<typeof s.ModelContextProfileSchema>;
export type ContextConfig = z.infer<typeof s.ContextConfigSchema>;
export type ContextItem = z.infer<typeof s.ContextItemSchema>;
export type ContextSource = z.infer<typeof s.ContextSourceSchema>;
export type ContextPriority = z.infer<typeof s.ContextPrioritySchema>;
export type ContextWindow = z.infer<typeof s.ContextWindowSchema>;
export type ContextBudget = z.infer<typeof s.ContextBudgetSchema>;
export type ContextRequest = z.infer<typeof s.ContextRequestSchema>;
export type ContextAssemblyResult = z.infer<typeof s.ContextAssemblyResultSchema>;
export type ContextSelectionResult = z.infer<typeof s.ContextSelectionResultSchema>;
export type CompressionResult = z.infer<typeof s.CompressionResultSchema>;
export type ContextSummary = z.infer<typeof s.ContextSummarySchema>;
export type TokenEstimate = z.infer<typeof s.TokenEstimateSchema>;
export type ContextMetrics = z.infer<typeof s.ContextMetricsSchema>;
