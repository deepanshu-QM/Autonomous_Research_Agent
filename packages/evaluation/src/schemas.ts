import { z } from 'zod';
const id = z
  .string()
  .regex(/^[a-zA-Z0-9_.-]{1,100}$/)
  .refine((v) => !['__proto__', 'constructor', 'prototype'].includes(v));
const count = z.int().nonnegative();
const num = z.number().nullable();
const ids = z.array(id);
const tool = z.enum(['calculator', 'text_analyzer', 'current_datetime']);
export const EvaluationCriterion = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('numeric'),
    expected: z.number(),
    tolerance: z.number().nonnegative().default(0),
  }),
  z.strictObject({ kind: z.enum(['exact', 'normalized']), expected: z.string() }),
  z.strictObject({ kind: z.literal('schema'), schema: z.record(z.string(), z.json()) }),
  z.strictObject({ kind: z.literal('fields'), fields: ids.min(1) }),
  z.strictObject({ kind: z.enum(['plan', 'recovery', 'compression', 'grounding', 'recall']) }),
  z.strictObject({ kind: z.literal('dependencies'), parents: z.int().positive() }),
  z.strictObject({ kind: z.literal('maxCalls'), limit: count }),
]);
export const EvaluationTask = z
  .strictObject({
    id,
    category: id,
    difficulty: z.enum(['easy', 'medium', 'hard']),
    split: z.enum(['development', 'held-out']),
    objective: z.string().trim().min(1).max(8000),
    criteria: z.array(EvaluationCriterion).min(1),
    required: z.array(tool).default([]),
    prohibited: ids.default([]),
    allowed: z.array(tool).default(['calculator', 'text_analyzer']),
    fault: z.boolean().default(false),
    fixtures: z
      .array(z.strictObject({ key: id, text: z.string().min(1).max(500), relevant: z.boolean() }))
      .default([]),
  })
  .refine(
    (t) =>
      t.required.every((k) => t.allowed.includes(k) && !t.prohibited.includes(k)) &&
      new Set(t.fixtures.map((f) => f.key)).size === t.fixtures.length &&
      new Set(t.fixtures.map((f) => f.text.trim())).size === t.fixtures.length &&
      t.criteria.some((c) => ['exact', 'normalized', 'numeric', 'schema', 'fields'].includes(c.kind)),
  );
export const EvaluationDataset = z
  .strictObject({ id, version: z.string().regex(/^\d+\.\d+\.\d+$/), tasks: z.array(EvaluationTask).min(1) })
  .refine((d) => new Set(d.tasks.map((t) => t.id)).size === d.tasks.length, 'Duplicate task IDs');
export const EvaluationSuite = z.strictObject({
  id,
  tasks: ids.min(1).refine((a) => new Set(a).size === a.length),
});
export const EvaluationConfig = z
  .strictObject({
    trials: z.int().min(1).max(100).default(1),
    maxDurationMs: z.int().positive().max(2147483647).default(180000),
    maxTokens: z.int().positive().default(12000),
    maxLLMCalls: z.int().positive().default(8),
    maxToolCalls: count.default(8),
    temperature: z.number().min(0).max(2).default(0),
    seed: count.default(42),
    window: z.int().min(2048).default(4096),
    output: z.int().positive().default(384),
    judge: z.boolean().default(false),
    costPerMillion: z.number().nonnegative().optional(),
  })
  .refine((c) => c.output + 256 < c.window);
export const ExperimentConfiguration = z
  .strictObject({
    id,
    tools: z.boolean(),
    planning: z.boolean(),
    replanning: z.boolean(),
    optimized: z.boolean(),
    memory: z.boolean(),
  })
  .refine((c) => (c.tools || !c.planning) && (c.planning || (!c.memory && !c.replanning)));
export const EvaluationRun = z.object({
  id: z.uuid(),
  experiment: z.uuid(),
  task: id,
  config: id,
  trial: z.int().positive(),
});
export const AgentTrajectory = z.object({
  objectiveId: z.uuid().optional(),
  status: z.string(),
  reason: z.string(),
  answer: z.string(),
  events: z.array(z.string()),
  calls: z.array(
    z.object({
      name: z.string(),
      args: z.json(),
      success: z.boolean().nullable(),
      output: z.json().optional(),
      error: z.string().optional(),
      id: z.string().optional(),
    }),
  ),
  plans: count,
  validPlans: count,
  edges: count,
  met: count,
  fanIn: count,
  retries: count,
  replans: count,
  retrieved: ids,
  compressions: count,
  llm: count,
  input: num,
  output: num,
  ms: z.number().nonnegative(),
  embeddings: count.default(0),
  embeddingTokens: num.default(null),
});
export const EvaluationScore = z.object({
  name: z.string(),
  mandatory: z.boolean(),
  pass: z.boolean().nullable(),
  detail: z.string().optional(),
});
export const EvaluationRubric = z.strictObject({
  relevance: z.string().min(1),
  completeness: z.string().min(1),
  consistency: z.string().min(1),
  instructions: z.string().min(1),
  clarity: z.string().min(1),
  grounding: z.string().min(1),
});
export const JudgeResult = z.object({
  verdict: z.enum(['pass', 'fail', 'A', 'B', 'tie', 'uncertain', 'invalid']),
  scores: z.record(z.string(), z.number()),
  calls: count,
  input: num,
  output: num,
  ms: z.number(),
});
export const EvaluationResult = z.object({
  run: EvaluationRun,
  trace: AgentTrajectory,
  scores: z.array(EvaluationScore),
  passed: z.boolean(),
  outcome: z.boolean(),
  measures: z.record(z.string(), num),
  judge: JudgeResult.optional(),
});
export const EvaluationMetric = z.object({
  value: num,
  n: count,
  sd: num.optional(),
  ci: z.tuple([z.number(), z.number()]).nullable().optional(),
});
export const Experiment = z.object({
  id: z.uuid(),
  dataset: id,
  version: z.string(),
  hash: z.string(),
  suite: EvaluationSuite,
  settings: EvaluationConfig,
  configs: z
    .array(ExperimentConfiguration)
    .min(1)
    .refine((a) => new Set(a.map((c) => c.id)).size === a.length),
  metadata: z.record(z.string(), z.json()),
});
export const ExperimentResult = z.object({ experiment: Experiment, results: z.array(EvaluationResult) });
export const BenchmarkReport = ExperimentResult.extend({
  metrics: z.record(z.string(), z.record(z.string(), EvaluationMetric)),
});
export type EvaluationTask = z.infer<typeof EvaluationTask>;
export type EvaluationDataset = z.infer<typeof EvaluationDataset>;
export type EvaluationSuite = z.infer<typeof EvaluationSuite>;
export type EvaluationConfig = z.infer<typeof EvaluationConfig>;
export type EvaluationRun = z.infer<typeof EvaluationRun>;
export type EvaluationResult = z.infer<typeof EvaluationResult>;
export type EvaluationMetric = z.infer<typeof EvaluationMetric>;
export type EvaluationCriterion = z.infer<typeof EvaluationCriterion>;
export type EvaluationRubric = z.infer<typeof EvaluationRubric>;
export type EvaluationScore = z.infer<typeof EvaluationScore>;
export type AgentTrajectory = z.infer<typeof AgentTrajectory>;
export type Experiment = z.infer<typeof Experiment>;
export type ExperimentConfiguration = z.infer<typeof ExperimentConfiguration>;
export type ExperimentResult = z.infer<typeof ExperimentResult>;
export type BenchmarkReport = z.infer<typeof BenchmarkReport>;
export type JudgeResult = z.infer<typeof JudgeResult>;
