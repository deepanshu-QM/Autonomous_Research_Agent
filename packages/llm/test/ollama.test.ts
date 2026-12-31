import { z } from 'zod';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OllamaProvider, LLMGateway } from '../src/index.ts';

const provider = new OllamaProvider({ baseUrl: 'http://ollama.test/', model: 'local' });
const messages = [{ role: 'user', content: 'Hello' }] as const;
const chat = { model: 'local', message: { role: 'assistant', content: 'Hi' }, done: true };
const http = vi.fn<typeof fetch>();
beforeEach(() => { vi.stubGlobal('fetch', http.mockReset()); });
afterEach(() => { vi.unstubAllGlobals(); });

it.each([false, true])('passes the schema and think=%s to Ollama', async thinking => {
  const format = { type: 'object' } as const;
  http.mockResolvedValue(Response.json({ ...chat, message: { role: 'assistant', content: '{}' } }));
  const result = await provider.generateWithSchema({ messages }, format, { thinking });
  expect(result.content).toBe('{}');
  expect(http).toHaveBeenCalledWith('http://ollama.test/api/chat', expect.objectContaining({
    body: JSON.stringify({ model: 'local', messages, stream: false, format, think: thinking }),
  }));
});

it('posts non-streaming chat and maps zero and positive counts', async () => {
  http.mockResolvedValue(Response.json({ ...chat, prompt_eval_count: 0, eval_count: 3 }));
  const signal = new AbortController().signal;
  expect(await provider.generate({ messages, signal })).toEqual({
    model: 'local', content: 'Hi', usage: { inputTokens: 0, outputTokens: 3, totalTokens: 3 },
  });
  expect(http).toHaveBeenCalledWith('http://ollama.test/api/chat', expect.objectContaining({
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ model: 'local', messages, stream: false }),
  }));
});

it('omits incomplete usage', async () => {
  http.mockResolvedValue(Response.json({ ...chat, eval_count: 4 }));
  expect(await provider.generate({ messages })).toEqual({ content: 'Hi', model: 'local' });
});

it.each([
  [404, '{"error":"model local not found"}', 'MODEL_NOT_FOUND'],
  [404, 'route not found', 'PROVIDER_ERROR'],
  [503, 'busy', 'PROVIDER_ERROR'],
  [200, 'invalid json', 'INVALID_RESPONSE'],
  [200, '{}', 'INVALID_RESPONSE'],
  [200, JSON.stringify({ ...chat, done: false }), 'INVALID_RESPONSE'],
  [200, JSON.stringify({ ...chat, eval_count: -1 }), 'INVALID_RESPONSE'],
] as const)('maps HTTP %i with %s to %s', async (status, body, code) => {
  http.mockResolvedValue(new Response(body, { status }));
  await expect(provider.generate({ messages })).rejects.toMatchObject({ code });
});

it('reports connection failures', async () => {
  http.mockRejectedValue(new TypeError('offline'));
  await expect(provider.generate({ messages })).rejects.toMatchObject({ code: 'CONNECTION_ERROR' });
});

it('propagates cancellation while reading the body', async () => {
  const controller = new AbortController();
  const response = new Response();
  vi.spyOn(response, 'text').mockImplementation(async () => {
    controller.abort();
    throw new Error('body aborted');
  });
  http.mockResolvedValue(response);
  const gateway = new LLMGateway(provider, 5000);
  await expect(gateway.generate({ messages, signal: controller.signal })).rejects.toMatchObject({ code: 'CANCELLED' });
});

it('bounds generation and preserves usage on a truncated structured answer', async () => {
  const limited = new OllamaProvider({ model: 'local', baseUrl: 'http://ollama.test', maxOutputTokens: 32 });
  const gateway = new LLMGateway(limited, 1000);
  http.mockResolvedValue(Response.json({ ...chat, done_reason: 'length', prompt_eval_count: 5, eval_count: 32 }));
  await expect(gateway.generateStructured({ messages }, z.string())).rejects.toMatchObject({
    code: 'INVALID_RESPONSE', stats: { attempts: 1, usage: { totalTokens: 37 } },
  });
  expect(http.mock.calls[0]?.[1]?.body).toContain('"num_predict":32');
});

it('preserves rate-limit headers and stripped server errors for classification',async()=>{
  http.mockResolvedValueOnce(new Response('private upstream data',{status:429,headers:{'retry-after':'2'}}));
  await expect(provider.generate({messages})).rejects.toMatchObject({
    code:'PROVIDER_ERROR',status:429,retryAfterMs:2000,message:'Ollama request failed (HTTP 429)'
  });
});
