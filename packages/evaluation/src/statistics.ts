import { isDeepStrictEqual } from 'node:util';
import type { EvaluationResult, EvaluationMetric, BenchmarkReport } from './schemas.ts';
const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
export function statistics(a: number[]): EvaluationMetric {
  const n = a.length;
  if (!n) return { value: null, n };
  const value = mean(a);
  const sd = n > 1 ? Math.sqrt(a.reduce((s, x) => s + (x - value) ** 2, 0) / (n - 1)) : null;
  return { value, n, sd };
}
// Wilson interval for independent binary observations.
export function wilson(hits: number, n: number): [number, number] {
  const p = hits / n,
    z = 1.96,
    d = 1 + (z * z) / n,
    center = (p + (z * z) / (2 * n)) / d;
  const radius = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, center - radius), Math.min(1, center + radius)];
}
export function aggregate(rows: EvaluationResult[]) {
  const metrics: Record<string, EvaluationMetric> = {};
  for (const key of new Set(rows.flatMap((r) => Object.keys(r.measures)))) {
    const values = rows.map((r) => r.measures[key]).filter((x): x is number => typeof x === 'number');
    metrics[key] = statistics(values);
    if (
      [
        'llm',
        'tools',
        'tokens',
        'input',
        'output',
        'cost',
        'judgeCalls',
        'judgeInput',
        'judgeOutput',
        'embeddings',
        'embeddingTokens',
        'retries',
        'replans',
      ].includes(key)
    )
      metrics['total_' + key] = {
        value: values.length === rows.length ? values.reduce((a, b) => a + b, 0) : null,
        n: values.length,
      };
  }
  if (rows.length && new Set(rows.map((r) => r.run.task)).size === rows.length)
    metrics.success!.ci = wilson(rows.filter((r) => r.passed).length, rows.length);
  const times = rows.map((r) => r.trace.ms).sort((a, b) => a - b),
    n = times.length;
  metrics.median = { value: n ? (times[Math.floor((n - 1) / 2)]! + times[Math.floor(n / 2)]!) / 2 : null, n };
  metrics.p95 = { value: times[Math.ceil(0.95 * n) - 1] ?? null, n };
  const successes = rows.filter((r) => r.passed).length;
  const total = metrics.total_tokens?.value;
  metrics.tokensPerSuccess = { value: successes && total != null ? total / successes : null, n: successes };
  return metrics;
}
export function compare(a: BenchmarkReport, b: BenchmarkReport, left: string, right: string) {
  const x = a.experiment,
    y = b.experiment;
  const controls = (e: typeof x) => [
    e.hash,
    e.suite.tasks,
    e.settings,
    e.metadata.model,
    e.metadata.digest,
    e.metadata.embedding,e.metadata.retryAttempts,
  ];
  if (!isDeepStrictEqual(controls(x), controls(y))) throw Error('Incompatible controls');
  const rows = a.results.filter((r) => r.run.config === left);
  const targets = b.results.filter((r) => r.run.config === right);
  if (
    !rows.length ||
    rows.length !== targets.length ||
    rows.length !== x.suite.tasks.length * x.settings.trials
  )
    throw Error('Incomplete comparison');
  const pairs = rows.map((r) => {
    const match = targets.find((s) => s.run.task === r.run.task && s.run.trial === r.run.trial);
    if (!match) throw Error('Missing trial');
    return [r, match] as const;
  });
  const delta: Record<string, EvaluationMetric> = {};
  for (const key of ['success', 'outcome', 'latency', 'tools', 'tokens']) {
    const diffs = pairs.flatMap(([r, s]) => {
      const u = r.measures[key],
        v = s.measures[key];
      return u == null || v == null ? [] : [v - u];
    });
    delta[key] = statistics(diffs);
  }
  return delta;
}
export class RegressionDetector {
  constructor(private limits = { success: 0.05, tokens: 0.2, latency: 0.25, tools: 0.2 }) {
    if (Object.values(limits).some((v) => !Number.isFinite(v) || v < 0))
      throw Error('Invalid regression thresholds');
  }
  check(a: BenchmarkReport, b: BenchmarkReport, left: string, right: string) {
    const delta = compare(a, b, left, right);
    const violations: string[] = [];
    for (const [k, v] of Object.entries(this.limits)) {
      const base = a.metrics[left]?.[k]?.value,
        diff = delta[k]?.value;
      if (
        base == null ||
        diff == null ||
        delta[k]?.n !== a.experiment.suite.tasks.length * a.experiment.settings.trials
      )
        violations.push('unavailable/' + k);
      else if (k === 'success' ? diff < -v : diff > v * base) violations.push(k);
    }
    for (const r of b.results.filter((r) => r.run.config === right))
      for (const s of r.scores)
        if (s.mandatory && s.pass !== true) violations.push(r.run.task + '/' + r.run.trial + '/' + s.name);
    return { delta, violations, passed: !violations.length };
  }
}
