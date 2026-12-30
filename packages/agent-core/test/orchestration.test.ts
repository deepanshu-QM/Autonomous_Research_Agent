import { describe, expect, it } from 'vitest';
import { LLMGateway, type LLMProvider, type ToolResponse } from '@research/llm';
import { calculator, ToolDispatcher, ToolRegistry } from '@research/tools';
import { AgentOrchestrator, type OrchestratorConfig, type ExecutionEvent } from '../src/index.ts';
import { answer, call, calls, invalid } from './fixtures/scripted-provider.ts';

const first = { id: 'T1', title: 'Product', description: 'Multiply 25 and 8', expectedOutcome: 'Product',
  requiredCapabilities: ['calculator'], dependencies: [] as string[] };
const second = { ...first, id: 'T2', dependencies: ['T1'] };
const revised = { ...second, description: 'Use multiplication' };
const yes = { status: 'success', reason: 'Correct' };
const product = { ...answer, content: '200' };
const pair = [calls(call), product];
const one = { tasks: [first] };
const two = { tasks: [first, second] };
const noRecovery = { attemptsPerTask: 1, maxRevisions: 0 };
const usage = { inputTokens: 2, outputTokens: 1, totalTokens: 3 };

function setup(structured: unknown[], replies: ToolResponse[], config: Partial<OrchestratorConfig> = {},
  options: { unsafe?: boolean; cancel?: ExecutionEvent['type']; hang?: boolean } = {}) {
  const registry = new ToolRegistry();
  registry.register({ ...calculator, retrySafe: !options.unsafe });
  const controller = new AbortController();
  const inputs: string[] = [];
  const reviews: string[] = [];
  const provider: LLMProvider = {
    async generate() { throw new Error('Unexpected inference'); },
    async generateWithSchema(request) {
      if (options.hang) return new Promise<never>(() => {});
      reviews.push(request.messages[1]!.content);
      return { content: JSON.stringify(structured.shift() ?? {}), model: 'mock', usage };
    },
    async generateWithTools(request) {
      inputs.push(request.messages[1]!.content);
      const next = replies.shift();
      if (!next) throw new Error('Unexpected inference');
      return { ...next, usage };
    },
  };
  const orchestrator = new AgentOrchestrator({
    gateway: new LLMGateway(provider, 3000), dispatcher: new ToolDispatcher(registry),
    permissions: new Set(['calculator:execute']), config,
    onEvent(e) { if (e.type === options.cancel) controller.abort(); },
  });
  return { inputs, reviews, run: () => orchestrator.run('Multiply 25 by 8', controller.signal) };
}

describe('objective execution', () => {
  it('propagates only direct results, schedules sequentially and counts calls once', async () => {
    const demo = setup([two, yes, yes], [...pair, ...pair]);
    const result = await demo.run();
    expect(result.status).toBe('completed');
    expect(result.answer).toBe('T1: 200\nT2: 200');
    expect(JSON.parse(demo.inputs[2]!).dependencies[0].output.evidence[0].observation.output.result).toBe(200);
    expect(result.metrics.llm).toMatchObject({ inferenceCalls: 7, inputTokens: 14, outputTokens: 7, totalTokens: 21 });
    expect(result.metrics.tools.executions).toBe(2);
    expect(result.events.filter(e => e.type === 'task.started').map(e => e.taskId)).toEqual(['T1', 'T2']);
  });

  it('keeps independent task contexts separate', async () => {
    const demo = setup([{ tasks: [first, { ...second, dependencies: [] }] }, yes, yes], [...pair, ...pair]);
    expect((await demo.run()).status).toBe('completed');
    expect(JSON.parse(demo.inputs[2]!).dependencies).toEqual([]);
  });

  it('recovers from a false claim without blocking descendants', async () => {
    const result = await setup([two, yes, yes], [answer, ...pair, ...pair]).run();
    expect(result.status).toBe('completed');
    expect(result.metrics.retries).toBe(1);
    expect(result.attempts[0]?.evaluation.reason).toContain('Missing');
  });

  it.each([[calls(invalid), product], [calls(call), { ...answer, content: '42' }], [answer]])(
    'rejects unsupported outputs %j', async (...replies) => {
      const result = await setup([two, yes], [...replies], noRecovery).run();
      expect(result.status).toBe('failed');
      expect(result.execution?.states[1]?.status).toBe('blocked');
      expect(result.metrics.llm.inferenceCalls).toBe(1 + replies.length);
    });

  it('rejects malformed review and preserves partial results', async () => {
    const result = await setup([two, yes, {}], [...pair, ...pair], noRecovery).run();
    expect(result.status).toBe('partial');
    expect(result.attempts[1]?.evaluation.status).toBe('uncertain');
    expect(result.answer).toBe('T1: 200');
    expect(result.metrics.llm.totalTokens).toBe(21);
  });

  it('replans remaining work and restores completed evidence', async () => {
    const demo = setup([two, yes, { tasks: [revised] }, yes], [...pair, answer, ...pair], { attemptsPerTask: 1 });
    const result = await demo.run();
    expect(result.status).toBe('completed');
    expect(result.revisions).toHaveLength(1);
    expect(result.metrics.tools.executions).toBe(2);
    expect(demo.reviews[2]).toContain('Missing successful observation');
    expect(JSON.parse(demo.inputs[3]!).dependencies).toEqual(JSON.parse(demo.inputs[2]!).dependencies);
  });

  it.each([
    { tasks: [first, revised] }, { tasks: [] }, { tasks: [{ ...revised, expectedOutcome: 'Skip' }] },
    { tasks: [{ ...revised, dependencies: ['T1', 'T2'] }] },
    { tasks: [{ ...revised, requiredCapabilities: ['calculator', 'shell'] }] },
  ])('rejects invalid revisions %j', async plan => {
    const result = await setup([two, yes, plan], [...pair, answer], { attemptsPerTask: 1 }).run();
    expect(result.terminationReason).toBe('invalid_revision');
    expect(result.execution?.plan).toEqual(two);
    expect(result.revisions).toHaveLength(0);
  });

  it('bounds plan revisions', async () => {
    const result = await setup([one, one], [answer, answer], { attemptsPerTask: 1, maxRevisions: 1 }).run();
    expect(result.status).toBe('failed');
    expect(result.metrics.replans).toBe(1);
  });

  it('prevents unsafe replay even within one agent step', async () => {
    const result = await setup([one], [calls(call, call)], {}, { unsafe: true }).run();
    expect(result.metrics.tools.executions).toBe(1);
    expect(result.metrics.retries + result.metrics.replans).toBe(0);
    expect(result.status).toBe('failed');
  });

  it('rejects a call outside the task scope even with trusted grants', async () => {
    const result = await setup([{ tasks: [{ ...first, requiredCapabilities: [] }] }], pair.slice(), noRecovery).run();
    expect(result.metrics.tools.executions).toBe(0);
    expect(result.status).toBe('failed');
  });

  it.each([
    [{ maxLLMCalls: 3 }, 'max_llm_calls'], [{ maxTokens: 8 }, 'max_tokens'],
    [{ maxToolCalls: 1 }, 'max_tool_calls'], [{ maxTaskAttempts: 1 }, 'max_task_attempts'],
    [{ maxPlanningCalls: 0 }, 'max_planning_calls'],
  ] as const)('shares limits %j', async (config, reason) => {
    const result = await setup([two, yes, yes], [...pair, ...pair], config).run();
    expect(result.terminationReason).toBe(reason);
    expect(result.status).not.toBe('completed');
  });

  it.each(['objective.started', 'task.started', 'evaluation.completed', 'replanning.started'] as const)(
    'cancels at %s', async cancel => {
      const result = await setup([one, yes], cancel === 'replanning.started' ? [answer] : [...pair],
        { attemptsPerTask: 1 }, { cancel }).run();
      expect(result.status).toBe('cancelled');
    });

  it('aborts a pending inference at the objective deadline', async () => {
    const result = await setup([], [], { maxDurationMs: 25 }, { hang: true }).run();
    expect(result.terminationReason).toBe('deadline_exceeded');
  });
});
