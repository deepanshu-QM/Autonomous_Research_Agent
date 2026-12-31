import { afterEach, expect, it, vi } from 'vitest';
import { OllamaEmbeddings, validateEmbedding } from '../src/index.ts';
const identity = { model: 'nomic-embed-text:latest', version: 'digest', dimensions: 2 };
afterEach(() => { vi.unstubAllGlobals(); });
it('rejects incompatible, zero, truncated, nonfinite and overflowing vectors', () => {
  for (const patch of [{ model: 'other' }, { version: 'other' }, { dimensions: 3 }, { vector: [0, 0] },
  { vector: [1] }, { vector: [NaN, 1] }, { vector: [1e99, 0] }]) {
    expect(() => validateEmbedding(identity, { ...identity, vector: [1, 2], ...patch })).toThrow();
  }
});
it('verifies the model before and after embedding and prefixes document inputs', async () => {
  const tags = { models: [{ name: identity.model, digest: identity.version }] };
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(tags))
    .mockResolvedValueOnce(Response.json({ model: identity.model, embeddings: [[1, 2]], prompt_eval_count: 3 }))
    .mockResolvedValueOnce(Response.json(tags));
  vi.stubGlobal('fetch', fetcher);
  const provider = new OllamaEmbeddings('http://localhost', identity);
  expect((await provider.embed({ text: 'abc', purpose: 'document' })).tokens).toBe(3);
  expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toMatchObject({ input: 'search_document: abc', truncate: false });
  await expect(provider.embed({ text: 'abc', purpose: 'query', signal: AbortSignal.abort() })).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(3);
});
