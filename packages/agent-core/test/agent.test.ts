import { expect, it } from 'vitest';
import { answer, call, calls, second, setup } from './fixtures/scripted-provider.ts';

it('returns direct answers with exactly one terminal event and fresh run state', async () => {
  const { agent, events, requests } = setup([answer, answer]);
  const first = await agent.run('one');
  expect(first).toMatchObject({ answer: 'Done', run: { status: 'completed' }, terminationReason: 'final_response',
    metrics: { iterations: 1, llm: { inferenceCalls: 1 }, tools: { executions: 0 } } });
  expect(events.map(e => e.type)).toEqual(['run.started', 'inference.started', 'inference.completed', 'run.completed']);
  const next = await agent.run('two');
  expect(next.run.id).not.toBe(first.run.id);
  expect(next.metrics.iterations).toBe(1);
  expect(requests[1]?.messages).toHaveLength(2);
});

it('feeds one observation back and records latency without leaking model text in events', async () => {
  const { agent, events, requests } = setup([{ ...calls(call), content: 'assistant text' }, answer]);
  const result = await agent.run('calculate');
  expect(result.metrics.toolRecords).toEqual([{ tool: 'calculator', success: true, durationMs: expect.any(Number) }]);
  expect(result.metrics.llm.calls).toHaveLength(2);
  expect(requests[0]?.tools.map(t => t.name)).toEqual(['calculator']);
  expect(requests[1]?.messages.at(-1)).toMatchObject({ id: 'a', name: 'calculator', content: '{"success":true,"output":{"result":200},"trust":"untrusted","source":"calculator"}' });
  expect(JSON.stringify(events)).not.toContain('assistant text');
  expect(events.map(e => e.type)).toContain('tool.completed');
});

it('processes dependent requests in separate iterations', async () => {
  const { agent, requests } = setup([calls(call), calls(second), answer]);
  const result = await agent.run('two calculations');
  expect(requests.map(r => r.messages.length)).toEqual([2, 4, 6]);
  expect(result.steps[1]?.observations[0]).toMatchObject({ output: { result: 165 } });
  expect(result.metrics).toMatchObject({ iterations: 3, tools: { successes: 2 } });
});

it('appends one assistant turn and ordered matching IDs for a batch', async () => {
  const { agent, requests, events } = setup([calls(call, second), answer]);
  await agent.run('batch');
  expect(requests[1]?.messages.slice(2)).toMatchObject([
    { role: 'assistant', toolCalls: [call, second] },
    { role: 'tool', id: 'a' }, { role: 'tool', id: 'b' },
  ]);
  expect(events.filter(e => e.type.startsWith('tool.')).map(e => e.type)).toEqual([
    'tool.requested', 'tool.completed', 'tool.requested', 'tool.completed',
  ]);
});

it('isolates events and permissions from mutating listeners and callers', async () => {
  const permissions = new Set(['calculator:execute']);
  const { agent } = setup([calls(call), answer], { permissions, onEvent(event) {
    if (event.type === 'tool.requested') Object.assign(event.call, { name: 'bad' });
    if (event.type === 'tool.completed') throw new Error('listener');
  } });
  permissions.clear();
  expect((await agent.run('calculate')).metrics.tools.successes).toBe(1);
});

it('rejects blank objectives and fails on empty assistant messages', async () => {
  const { agent } = setup([calls()]);
  await expect(agent.run(' ')).rejects.toThrow();
  expect((await agent.run('empty')).terminationReason).toBe('unrecoverable_error');
});
