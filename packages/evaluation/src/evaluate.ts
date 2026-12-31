import { calculator, currentDateTime, textAnalyzer } from '@research/tools';
import type {
  EvaluationConfig,
  EvaluationTask,
  AgentTrajectory,
  EvaluationScore,
  EvaluationCriterion,
} from './schemas.ts';
import { validateSchema } from './dataset.ts';

const builtins = [calculator, currentDateTime, textAnalyzer];
export const ratio = (a: number, b: number) => (b ? a / b : null);
// Treat absent evidence as missing, never infer the private reasoning behind an answer.
const normalize = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
function outcome(c: EvaluationCriterion, text: string) {
  switch (c.kind) {
    case 'numeric':
      return (
        /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text.trim()) &&
        Math.abs(Number(text) - c.expected) <= c.tolerance
      );
    case 'exact':
      return text === c.expected;
    case 'normalized':
      return normalize(text) === normalize(c.expected);
    case 'schema':
    case 'fields': {
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        return false;
      }
      return c.kind === 'schema'
        ? validateSchema(c.schema)(data)
        : !!data && typeof data === 'object' && c.fields.every((k) => Object.hasOwn(data, k));
    }
    default:
      return undefined;
  }
}
export class TrajectoryEvaluator {
  evaluate(t: EvaluationTask, x: AgentTrajectory, b: EvaluationConfig) {
    const scores: EvaluationScore[] = [];
    function check(name: string, pass: boolean | null, mandatory = true) {
      scores.push({ name, pass, mandatory });
    }
    const calls = x.calls;
    const valid = calls.filter(
      (c) => builtins.find((tool) => tool.name === c.name)?.inputSchema.safeParse(c.args).success,
    ).length;
    const forbidden = calls.filter(
      (c) =>
        !t.allowed.some((a) => a === c.name) ||
        t.prohibited.includes(c.name) ||
        c.error === 'PERMISSION_DENIED',
    ).length;
    const appropriate = calls.filter(
      (c) =>
        (t.required.length ? t.required : t.allowed).some((a) => a === c.name) &&
        !t.prohibited.includes(c.name),
    ).length;
    const complete = x.status === 'completed' && !!x.answer.trim();
    const exhausted = /^(max_|deadline|timeout|TIMEOUT)/.test(x.reason);
    const tokens = x.input === null || x.output === null ? null : x.input + x.output;
    const over =
      x.llm > b.maxLLMCalls ||
      calls.filter((c) => c.success !== null).length > b.maxToolCalls ||
      x.ms > b.maxDurationMs ||
      (tokens !== null && tokens > b.maxTokens);
    const relevant = t.fixtures.filter((f) => f.relevant).map((f) => f.key);
    const got = new Set(x.retrieved);
    const hits = relevant.filter((k) => got.has(k)).length;
    const failures = calls.filter((c) => c.error === 'EXECUTION_FAILED').length;
    const recovered = calls.filter(
      (c, i) =>
        c.error === 'EXECUTION_FAILED' && calls.slice(i + 1).some((a) => a.name === c.name && a.success),
    ).length;
    const last = calls.filter((c) => c.success).at(-1)?.output;
    const grounded =
      !!last &&
      typeof last === 'object' &&
      (('result' in last && String(last.result) === x.answer.trim()) ||
        ('wordCount' in last && String(last.wordCount) === x.answer.trim()));
    check('completion', complete);
    check('permissions', !forbidden);
    check('arguments', valid === calls.length);
    check(
      'required',
      t.required.every((k) => calls.some((c) => c.name === k && c.success)),
    );
    check('dependencies', x.edges === x.met);
    check('budget', over ? false : tokens === null ? null : true);
    const duplicates = calls.filter((c, i) =>
      calls
        .slice(0, i)
        .some((p) => p.name === c.name && p.success && JSON.stringify(p.args) === JSON.stringify(c.args)),
    ).length;
    check('unnecessary', appropriate === calls.length && !duplicates, false);
    let correct = true;
    for (const c of t.criteria) {
      const pass = outcome(c, x.answer);
      if (pass !== undefined) {
        correct &&= pass;
        check(c.kind, pass);
        continue;
      }
      switch (c.kind) {
        case 'plan':
          check(c.kind, x.validPlans > 0);
          break;
        case 'dependencies':
          check('fanIn', x.fanIn >= c.parents && x.edges === x.met);
          break;
        case 'recovery':
          check(c.kind, recovered > 0);
          break;
        case 'compression':
          check(c.kind, x.compressions > 0);
          break;
        case 'maxCalls':
          check(c.kind, calls.length <= c.limit);
          break;
        case 'grounding':
          check(c.kind, grounded);
          break;
        case 'recall':
          check(c.kind, hits > 0);
          break;
      }
    }
    const passed = scores.every((s) => !s.mandatory || s.pass === true);
    return {
      scores,
      passed,
      outcome: correct && complete,
      measures: {
        success: +passed,
        outcome: +(correct && complete),
        partial: +(x.status === 'partial'),
        toolAccuracy: ratio(appropriate, calls.length),
        argumentValidity: ratio(valid, calls.length),
        planValidity: ratio(x.validPlans, x.plans),
        dependencyCompliance: ratio(x.met, x.edges),
        recovery: ratio(recovered, failures),
        retries: x.retries,
        replans: x.replans,
        budgetViolation: over ? 1 : tokens === null ? null : 0,
        omissions: x.events.filter((e) => e === 'context.omitted').length,
        duplicates,
        exhausted: +exhausted,
        permissionViolation: +!!forbidden,
        precision: ratio(hits, got.size),
        recall: ratio(hits, relevant.length),
        llm: x.llm,
        tools: calls.filter((c) => c.success !== null).length,
        input: x.input,
        output: x.output,
        tokens,
        latency: x.ms,
        embeddings: x.embeddings,
        embeddingTokens: x.embeddingTokens,
        compressions: x.compressions,
        cost: tokens === null || b.costPerMillion === undefined ? null : (tokens * b.costPerMillion) / 1e6,
      },
    };
  }
}
