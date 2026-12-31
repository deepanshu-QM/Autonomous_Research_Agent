import {requireLocalDestination,hasSecret} from '@research/security';
import { guarded, retryAfter } from '@research/reliability';
import { z } from 'zod';

export const EmbeddingIdentitySchema = z.strictObject({
  model: z.string().min(1), version: z.string().min(1), dimensions: z.int().positive().max(16000),
});
export const EmbeddingRequestSchema = z.strictObject({
  text: z.string().trim().min(1).max(8000), purpose: z.enum(['query', 'document']),
  signal: z.instanceof(AbortSignal).optional(),
});
export const EmbeddingResponseSchema = EmbeddingIdentitySchema.extend({
  vector: z.array(z.number().finite()), tokens: z.int().nonnegative().optional(),
}).refine(r => r.vector.length === r.dimensions && r.vector.some(x => Math.fround(x) !== 0) &&
  r.vector.every(x => Number.isFinite(Math.fround(x))), 'Invalid vector');
export type EmbeddingIdentity = z.infer<typeof EmbeddingIdentitySchema>;
export type EmbeddingRequest = z.infer<typeof EmbeddingRequestSchema>;
export type EmbeddingResponse = z.infer<typeof EmbeddingResponseSchema>;
export interface EmbeddingProvider {
  readonly identity: EmbeddingIdentity;
  embed(input: EmbeddingRequest): Promise<EmbeddingResponse>;
}
export function validateEmbedding(identity: EmbeddingIdentity, value: unknown) {
  const result = EmbeddingResponseSchema.parse(value);
  if (identity.model !== result.model || identity.version !== result.version ||
    identity.dimensions !== result.dimensions) throw new Error('Incompatible embedding model');
  return result;
}

export class OllamaEmbeddings implements EmbeddingProvider {
  readonly identity: EmbeddingIdentity;
  private base: string;
  constructor(base: string, identity: EmbeddingIdentity, private timeoutMs = 30000) {
    const url = new URL(base);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error('Invalid embedding endpoint');
    }
    this.base = base.replace(/\/+$/, '');
    this.identity = Object.freeze(EmbeddingIdentitySchema.parse(identity));
  }
  private async verify(signal: AbortSignal) {
    const response = await fetch(this.base + '/api/tags', { signal, redirect: 'error' });
    if (!response.ok) throw Object.assign(Error('Cannot verify embedding model'),{status:response.status,retryAfterMs:retryAfter(response.headers.get('retry-after'))});
    const tags = z.object({ models: z.array(z.object({ name: z.string(), digest: z.string() })) }).parse(await response.json());
    if (!tags.models.some(m => m.name === this.identity.model && m.digest === this.identity.version)) {
      throw new Error('Embedding model absent or changed. Verify the digest and re-embed.');
    }
  }
  async embed(input: EmbeddingRequest): Promise<EmbeddingResponse> {
    requireLocalDestination(this.base);
    if(hasSecret(input.text))throw Error('Sensitive embedding input');
    const request = EmbeddingRequestSchema.parse(input);
    return guarded('embedding',request.signal,s=>this.send({...request,signal:s}));
  }
  private async send(request:EmbeddingRequest) {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
    signal.throwIfAborted();
    await this.verify(signal);
    const prefix = this.identity.model.startsWith('nomic-embed-text:') ? 'search_' + request.purpose + ': ' : '';
    const response = await fetch(this.base + '/api/embed', {
      method: 'POST', signal, redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: this.identity.model, input: prefix + request.text, truncate: false }),
    });
    if (!response.ok) throw Object.assign(Error('Embedding request failed'),{status:response.status,retryAfterMs:retryAfter(response.headers.get('retry-after'))});
    const body = z.object({
      model: z.string(), embeddings: z.array(z.array(z.number())).length(1),
      prompt_eval_count: z.int().nonnegative().optional()
    }).parse(await response.json());
    await this.verify(signal);
    return validateEmbedding(this.identity, {
      ...this.identity, model: body.model,
      vector: body.embeddings[0], tokens: body.prompt_eval_count
    });
  }
}
