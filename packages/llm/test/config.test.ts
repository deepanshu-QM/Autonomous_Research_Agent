import { expect, it } from 'vitest';
import { loadConfig } from '../src/index.ts';

const env = { OLLAMA_BASE_URL: 'http://localhost:11434/', OLLAMA_MODEL: ' test ', LLM_TIMEOUT_MS: '500' };

it('normalizes environment settings', () => {
  expect(loadConfig(env)).toEqual({ baseUrl: 'http://localhost:11434', model: 'test', timeoutMs: 500 });
});

it.each([
  ['OLLAMA_BASE_URL', 'bad'], ['OLLAMA_BASE_URL', 'file:///tmp'],
  ['OLLAMA_BASE_URL', 'https://user:secret@host'], ['OLLAMA_MODEL', ' '],
  ['LLM_TIMEOUT_MS', '0'], ['LLM_TIMEOUT_MS', '1.5'], ['LLM_TIMEOUT_MS', '2147483648'],
] as const)('rejects invalid %s (%s)', (key, value) => {
  expect(() => loadConfig({ ...env, [key]: value })).toThrow(key);
});

it('requires configuration', () => {
  expect(() => loadConfig({})).toThrow('OLLAMA_MODEL');
});
