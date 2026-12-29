import { afterEach, expect, it, vi } from 'vitest';
import { LLMGateway, OllamaProvider } from '../src/index.ts';

const provider = new OllamaProvider({ baseUrl: 'http://ollama.test', model: 'local' });
const gateway = new LLMGateway(provider, 5000);
const definition = { name: 'clock', description: 'Read time', parameters: { type: 'object' } } as const;
const request = { messages: [{ role: 'user', content: 'time?' }], tools: [definition] } as const;
const call = { id: 'abc', function: { name: 'clock', arguments: {} } };
function reply(tool_calls: unknown) {
  return Response.json({ done: true, model: 'local', message: { role: 'assistant', content: '', tool_calls } });
}
afterEach(() => { vi.unstubAllGlobals(); });

it('translates native definitions, preserves empty assistant calls and encodes the observation', async () => {
  const http = vi.fn<typeof fetch>().mockResolvedValueOnce(reply([call])).mockResolvedValueOnce(
    Response.json({ done: true, model: 'local', message: { role: 'assistant', content: 'noon' } }));
  vi.stubGlobal('fetch', http);
  const first = await gateway.generateWithTools(request);
  expect(first.toolCalls).toEqual([{ id: 'abc', name: 'clock', arguments: {} }]);
  const last = await gateway.generateWithTools({ tools: [], messages: [
    ...request.messages, { role: 'assistant', content: '', toolCalls: first.toolCalls },
    { role: 'tool', name: 'clock', id: 'abc', content: '12:00' },
  ] });
  expect(last.content).toBe('noon');
  const bodies = http.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
  expect(bodies[0]).toMatchObject({ think: false, stream: false, tools: [{ type: 'function', function: definition }] });
  expect(bodies[1]).not.toHaveProperty('tools');
  expect(bodies[1].messages).toEqual([...request.messages,
    { role: 'assistant', content: '', tool_calls: [call] },
    { role: 'tool', tool_name: 'clock', tool_call_id: 'abc', content: '12:00' },
  ]);
});

it.each([{}, { function: { name: 'x', arguments: 'bad' } }])('rejects malformed calls %j', async invalid => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply([invalid])));
  await expect(gateway.generateWithTools(request)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});

it('keeps only the final answer when a template leaks a reasoning prefix', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
    done: true, model: 'local', message: { role: 'assistant', content: 'prefix</think> 42' },
  })));
  expect((await gateway.generateWithTools(request)).content).toBe('42');
});

it('requires native capability', async () => {
  const plain = new LLMGateway({ generate: vi.fn() }, 1000);
  await expect(plain.generateWithTools(request)).rejects.toMatchObject({ code: 'TOOL_CALLING_UNSUPPORTED' });
});
