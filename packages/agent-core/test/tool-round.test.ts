import { expect, it, vi } from 'vitest';
import { LLMGateway, type ToolRequest, type ToolResponse } from '@research/llm';
import { ToolDispatcher, ToolRegistry, calculator } from '@research/tools';
import { runToolRound } from '../src/index.ts';

const call = { name: 'calculator', arguments: { operation: 'multiply', a: 3, b: 4 } };
const first = { model: 'fake', content: '', toolCalls: [call] };
const last = { model: 'fake', content: 'Twelve', toolCalls: [] };
function setup() {
  const registry = new ToolRegistry();
  registry.register(calculator);
  const dispatcher = new ToolDispatcher(registry);
  const execute = vi.spyOn(dispatcher, 'execute');
  const generateWithTools = vi.fn<(req: ToolRequest) => Promise<ToolResponse>>();
  const gateway = new LLMGateway({ generate: vi.fn(), generateWithTools }, 1000);
  const controller = new AbortController();
  const options = { objective: '3 times 4', gateway, dispatcher, permissions: new Set(['calculator:execute']),
    signal: controller.signal };
  return { options, controller, execute, generateWithTools };
}

it('sends the original assistant call and validated observation, then stops', async () => {
  const { options, generateWithTools, execute } = setup();
  generateWithTools.mockResolvedValueOnce(first).mockResolvedValueOnce(last);
  const result = await runToolRound(options);
  expect(result).toMatchObject({ answer: 'Twelve', metrics: { llm: { inferenceCalls: 2 }, tools: { successes: 1 } } });
  expect(execute).toHaveBeenCalledTimes(1);
  const followup = generateWithTools.mock.calls[1]?.[0];
  expect(followup?.tools).toEqual([]);
  expect(followup?.messages.slice(-2)).toEqual([
    { role: 'assistant', content: '', toolCalls: [call] },
    { role: 'tool', name: 'calculator', content: '{"success":true,"output":{"result":12}}' },
  ]);
});

it('returns a direct answer without execution', async () => {
  const { options, generateWithTools, execute } = setup();
  generateWithTools.mockResolvedValue(last);
  expect((await runToolRound(options)).metrics.llm.inferenceCalls).toBe(1);
  expect(execute).not.toHaveBeenCalled();
});

it('filters discovery and returns a denied observation for hallucinated grants', async () => {
  const { options, generateWithTools } = setup();
  options.permissions.clear();
  generateWithTools.mockResolvedValueOnce(first).mockResolvedValueOnce(last);
  const result = await runToolRound(options);
  expect(generateWithTools.mock.calls[0]?.[0].tools).toEqual([]);
  expect(generateWithTools.mock.calls[1]?.[0].messages.at(-1)?.content).toContain('PERMISSION_DENIED');
  expect(result.metrics.tools.failures).toBe(1);
});

it('reports an invalid divisor as a failure observation without calculating', async () => {
  const { options, generateWithTools } = setup();
  const invalid = { name: 'calculator', arguments: { operation: 'divide', a: 100, b: 0 } };
  generateWithTools.mockResolvedValueOnce({ ...first, toolCalls: [invalid] })
    .mockResolvedValueOnce({ ...last, content: 'Cannot divide by zero.' });
  const result = await runToolRound(options);
  expect(result.observation).toMatchObject({ success: false, error: { code: 'INVALID_ARGUMENTS' } });
  expect(generateWithTools.mock.calls[1]?.[0].messages.at(-1)?.content).toContain('INVALID_ARGUMENTS');
  expect(result.metrics.tools.failures).toBe(1);
});

it('stops before the second inference if cancelled during dispatch', async () => {
  const { options, execute, controller, generateWithTools } = setup();
  generateWithTools.mockResolvedValue(first);
  execute.mockImplementationOnce(async () => {
    controller.abort();
    return { tool: 'calculator', success: false, durationMs: 1, error: { code: 'CANCELLED', message: 'cancelled' } };
  });
  await expect(runToolRound(options)).rejects.toMatchObject({ code: 'CANCELLED' });
  expect(generateWithTools).toHaveBeenCalledTimes(1);
});

it('rejects a batch before execution', async () => {
  const { options, generateWithTools, execute } = setup();
  generateWithTools.mockResolvedValue({ ...first, toolCalls: [call, call] });
  await expect(runToolRound(options)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(execute).not.toHaveBeenCalled();
});

it('never runs a second round', async () => {
  const { options, generateWithTools, execute } = setup();
  generateWithTools.mockResolvedValue(first);
  await expect(runToolRound(options)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(execute).toHaveBeenCalledTimes(1);
  expect(generateWithTools).toHaveBeenCalledTimes(2);
});

it('does not infer after cancellation', async () => {
  const { controller, options, generateWithTools } = setup();
  controller.abort();
  await expect(runToolRound(options)).rejects.toMatchObject({ code: 'CANCELLED' });
  expect(generateWithTools).not.toHaveBeenCalled();
});
