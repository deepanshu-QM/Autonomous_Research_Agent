import { z } from 'zod';
const ms = z.int().positive().max(2147483647);
const count = z.int().nonnegative();
const positive = z.int().positive();
export const Domain = z.enum(['inference', 'embedding', 'tool', 'database', 'fallback']);
export const Operation = z.enum([
  ...Domain.options,
  'security','api','submission','dispatch','queue_wait','worker','lease','recovery','job_retry',
  'objective',
  'planning',
  'scheduling',
  'replanning',
  'task',
  'context',
  'memory',
  'evaluation',
  'checkpoint',
  'retry',
  'shutdown',
  'health',
  'summary',
]);
export const FaultCategory = z.enum([
  'network',
  'provider',
  'rate_limit',
  'server',
  'authentication',
  'authorization',
  'invalid_response',
  'arguments',
  'invalid_request',
  'database',
  'conflict',
  'context',
  'timeout',
  'resource',
  'budget',
  'cancelled',
  'ambiguous',
  'unknown',
  'open',
  'backpressure',
  'shutdown',
]);
export const FaultClassification = z.strictObject({
  category: FaultCategory,
  transient: z.boolean(),
  recoverable: z.boolean(),
  outage: z.boolean(),
  ambiguous: z.boolean(),
  status: z.int().optional(),
  retryAfterMs: count.optional(),
});
export const RetryPolicy = z.strictObject({
  mode: z.enum(['fixed', 'exponential']).default('exponential'),
  attempts: positive.max(8).default(3),
  baseMs: ms.default(150),
  capMs: ms.default(4000),
  jitter: z.boolean().default(true),
});
export const RetryContext = z.strictObject({
  deadline: z.number(),
  safety: z.enum(['safe', 'external', 'unsafe']),
  key: z.string().min(1).optional(),
  signal: z.instanceof(AbortSignal).optional(),
});
export const CircuitBreakerConfig = z.strictObject({
  threshold: positive.max(10000).default(4),
  windowMs: ms.default(30000),
  cooldownMs: ms.default(15000),
  probes: positive.max(16).default(1),
});
export const CircuitBreakerState = z.enum(['closed', 'open', 'half-open']);
export const RateLimitConfig = z.strictObject({
  capacity: positive.default(8),
  perSecond: z.number().positive().default(4),
  concurrency: positive.default(1),
  queue: count.max(1000).default(8),
  waitMs: count.max(2147483647).default(5000),
});
export const TimeoutConfig = z.strictObject({
  objective: ms.default(900000),
  planning: ms.default(300000),
  inference: ms.default(180000),
  tool: ms.default(5000),
  memory: ms.default(30000),
  embedding: ms.default(30000),
  database: ms.default(10000),
  evaluation: ms.default(180000),
  shutdown: ms.default(10000),
});
export const FallbackPolicy = z.strictObject({
  approved: z.boolean().default(false),
  local: z.literal(true),
  tools: z.boolean(),
  structured: z.boolean(),
  window: positive,
});
export const ReliabilityConfig = z.strictObject({
  retry: RetryPolicy.prefault({}),
  circuit: CircuitBreakerConfig.prefault({}),
  timeouts: TimeoutConfig.prefault({}),
  limits: z.partialRecord(Domain, RateLimitConfig).default({}),
  logging: z.enum(['silent', 'debug', 'info', 'warn', 'error', 'fatal']).default('silent'),
  tracing: z.enum(['off', 'console', 'otlp', 'memory']).default('off'),
  otlp: z.url().optional(),
});
export const DependencyHealth = z.strictObject({
  name: z.string(),
  required: z.boolean(),
  available: z.boolean(),
  ms: z.number().nonnegative(),
  fault: FaultCategory.optional(),
});
export const ReliabilityEvent = z.strictObject({
  operation: Operation,
  at: z.number(),
  durationMs: z.number().nonnegative(),
  outcome: z.enum(['success', 'failure', 'degraded', 'transition', 'retry', 'rejected']),
  category: FaultCategory.optional(),
  state: CircuitBreakerState.optional(),
});
export const ReliabilityMetrics = z.object({
  requests: count,
  timeoutRate: z.number().nullable(),
  cancellationRate: z.number().nullable(),
  degraded: count,
  totalMs: z.number().nonnegative(),
  successRate: z.number().nullable(),
  errorRate: z.number().nullable(),
  retries: count,
  timeouts: count,
  cancellations: count,
  transitions: count,
  circuitRejections: count,
  rateRejections: count,
  queueDepth: count,
  active: count,
  queueWaitMs: z.number(),
  fallbacks: count,
  recoveryRate: z.number().nullable(),
  availability: z.number().nullable(),
  p50: z.number().nullable(),
  p95: z.number().nullable(),
  p99: z.number().nullable(),
});
export const FaultInjectionConfig = z.strictObject({
  enabled: z.literal(true),
  scenario: z.enum([
    'offline',
    '429',
    '500',
    '503',
    'slow',
    'malformed',
    'tool_timeout',
    'database',
    'conflict',
    'memory',
    'interrupt',
    'saturation',
  ]),
  times: positive.max(20).default(1),
});
export type Domain = z.infer<typeof Domain>;
export type Operation = z.infer<typeof Operation>;
export type FaultCategory = z.infer<typeof FaultCategory>;
export type FaultClassification = z.infer<typeof FaultClassification>;
export type RetryPolicy = z.infer<typeof RetryPolicy>;
export type RetryContext = z.infer<typeof RetryContext>;
export type CircuitBreakerConfig = z.infer<typeof CircuitBreakerConfig>;
export type CircuitBreakerState = z.infer<typeof CircuitBreakerState>;
export type RateLimitConfig = z.infer<typeof RateLimitConfig>;
export type TimeoutConfig = z.infer<typeof TimeoutConfig>;
export type FallbackPolicy = z.infer<typeof FallbackPolicy>;
export type ReliabilityConfig = z.infer<typeof ReliabilityConfig>;
export type DependencyHealth = z.infer<typeof DependencyHealth>;
export type ReliabilityEvent = z.infer<typeof ReliabilityEvent>;
export type ReliabilityMetrics = z.infer<typeof ReliabilityMetrics>;
export type FaultInjectionConfig = z.infer<typeof FaultInjectionConfig>;
