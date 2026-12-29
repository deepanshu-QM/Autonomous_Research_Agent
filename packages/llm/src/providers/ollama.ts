import { z } from 'zod';
import { LLMError } from '../errors.ts';
import type { LLMProvider, LLMRequest, LLMResponse } from '../types.ts';

const chatResponse = z.object({
  model: z.string().min(1),
  done: z.literal(true),
  message: z.object({ role: z.literal('assistant'), content: z.string() }),
  prompt_eval_count: z.number().int().nonnegative().optional(),
  eval_count: z.number().int().nonnegative().optional(),
});

const errorResponse = z.object({ error: z.string() });

export class OllamaProvider implements LLMProvider {
  private readonly endpoint: string;
  private readonly model: string;

  constructor(config: { baseUrl: string; model: string }) {
    this.endpoint = config.baseUrl.replace(/\/+$/, '') + '/api/chat';
    this.model = config.model;
  }

  generate(request: LLMRequest): Promise<LLMResponse> {
    return this.chat(request);
  }

  generateWithSchema(request: LLMRequest, schema: z.core.JSONSchema.JSONSchema, options: { thinking: boolean }) {
    return this.chat(request, { format: schema, think: options.thinking });
  }

  private async chat(
    { messages, signal }: LLMRequest,
    structured?: { format: z.core.JSONSchema.JSONSchema; think: boolean },
  ): Promise<LLMResponse> {
    let response: Response;
    let body: string;
    try {
      response = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        body: JSON.stringify({ model: this.model, messages, stream: false, ...structured }),
        signal: signal ?? null,
      });
      body = await response.text();
    } catch (cause) {
      if (signal?.aborted) throw new LLMError('CANCELLED', 'Request aborted', { cause });
      throw new LLMError('CONNECTION_ERROR', 'Could not communicate with Ollama', { cause });
    }

    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch (cause) {
      if (response.ok) throw new LLMError('INVALID_RESPONSE', 'Expected JSON from Ollama', { cause });
    }

    const failure = errorResponse.safeParse(data);
    if (!response.ok || failure.success) {
      if (response.status === 404 && failure.success && /\bmodel\b.*\bnot found\b/i.test(failure.data.error)) {
        throw new LLMError('MODEL_NOT_FOUND', 'Configured Ollama model is unavailable');
      }
      throw new LLMError('PROVIDER_ERROR', `Ollama request failed (HTTP ${response.status})`);
    }

    const parsed = chatResponse.safeParse(data);
    if (!parsed.success) {
      throw new LLMError('INVALID_RESPONSE', 'Unexpected Ollama chat response', { cause: parsed.error });
    }
    const { model, message, prompt_eval_count: inputTokens, eval_count: outputTokens } = parsed.data;
    const result: LLMResponse = { model, content: message.content };
    if (inputTokens !== undefined && outputTokens !== undefined) {
      result.usage = { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens };
    }
    return result;
  }
}
