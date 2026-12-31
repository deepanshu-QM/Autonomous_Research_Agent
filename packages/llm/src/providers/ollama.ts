import {requireLocalDestination,hasSecret} from '@research/security';
import { retryAfter } from '@research/reliability';
import { z } from 'zod';
import { LLMError } from '../errors.ts';
import type { LLMProvider, LLMRequest, LLMResponse, ToolMessage, ToolRequest, ToolResponse } from '../types.ts';

function encodeMessage(message: ToolMessage) {
  if (message.role === 'tool') {
    return { role: 'tool', tool_name: message.name, content: message.content,
      ...(message.id && { tool_call_id: message.id }) };
  }
  if ('toolCalls' in message) {
    return { role: 'assistant', content: message.content,
      tool_calls: message.toolCalls.map(call => ({
        ...(call.id && { id: call.id }),
        function: { name: call.name, arguments: call.arguments },
      })) };
  }
  return message;
}

const chatResponse = z.object({
  model: z.string().min(1),
  done: z.literal(true),
  done_reason: z.string().optional(),
  message: z.object({
    role: z.literal('assistant'),
    content: z.string(),
    tool_calls: z.array(z.object({
      id: z.string().optional(),
      function: z.object({
        name: z.string().min(1).max(128),
        arguments: z.record(z.string(), z.unknown()),
      }),
    })).optional(),
  }),
  prompt_eval_count: z.number().int().nonnegative().optional(),
  eval_count: z.number().int().nonnegative().optional(),
});

const errorResponse = z.object({ error: z.string() });

export class OllamaProvider implements LLMProvider {
  private readonly sampling: { temperature?: number; seed?: number };
  private readonly endpoint: string;
  private readonly model: string;

  private readonly contextWindow: number | undefined;
  private readonly maxOutputTokens: number | undefined;

  constructor(config: { temperature?: number; seed?: number; baseUrl: string; model: string; maxOutputTokens?: number; contextWindow?: number }) {
    this.sampling = {
      ...(config.temperature !== undefined && { temperature: z.number().min(0).max(2).parse(config.temperature) }),
      ...(config.seed !== undefined && { seed: z.int().nonnegative().parse(config.seed) }),
    };
    this.contextWindow = z.int().positive().optional().parse(config.contextWindow);
    this.maxOutputTokens = z.int().positive().optional().parse(config.maxOutputTokens);
    this.endpoint = config.baseUrl.replace(/\/+$/, '') + '/api/chat';
    this.model = config.model;
  }

  async generate(request: LLMRequest): Promise<LLMResponse> {
    const { toolCalls, ...response } = await this.chat(request);
    if (toolCalls.length) throw new LLMError('INVALID_RESPONSE', 'Unexpected tool request');
    return response;
  }

  async generateWithSchema(request: LLMRequest, schema: z.core.JSONSchema.JSONSchema, options: { thinking: boolean }) {
    const { toolCalls, ...response } = await this.chat(request, { format: schema, think: options.thinking });
    if (toolCalls.length) throw new LLMError('INVALID_RESPONSE', 'Unexpected tool request');
    return response;
  }

  async generateWithTools(request: ToolRequest): Promise<ToolResponse> {
    const tools = request.tools.map(definition => ({ type: 'function', function: definition }));
    const response = await this.chat(request, { think: false, ...(tools.length && { tools }) });
    // Some Qwen templates still include a reasoning prefix with think disabled.
    const marker = '</think>';
    const end = response.content.lastIndexOf(marker);
    if (end >= 0) response.content = response.content.slice(end + marker.length).trim();
    if (response.content.trimStart().startsWith('<think>')) {
      throw new LLMError('INVALID_RESPONSE', 'Incomplete reasoning block in tool response');
    }
    return response;
  }

  private async chat(
    { messages, signal }: LLMRequest | ToolRequest,
    options?: { format?: z.core.JSONSchema.JSONSchema; think: boolean; tools?: readonly unknown[] },
  ): Promise<ToolResponse> {
    requireLocalDestination(this.endpoint);
    if(hasSecret(messages))throw new LLMError('INVALID_REQUEST','Sensitive prompt');
    let response: Response;
    let body: string;
    try {
      response = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        body: JSON.stringify({ model: this.model, messages: messages.map(encodeMessage), stream: false,
          ...(this.maxOutputTokens && { options: { ...this.sampling, num_predict: this.maxOutputTokens, num_ctx: this.contextWindow } }), ...options }),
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
      throw new LLMError('PROVIDER_ERROR', `Ollama request failed (HTTP ${response.status})`, {
        status:response.status,retryAfterMs:retryAfter(response.headers.get('retry-after'))
      });
    }

    const parsed = chatResponse.safeParse(data);
    if (!parsed.success) {
      throw new LLMError('INVALID_RESPONSE', 'Unexpected Ollama chat response', { cause: parsed.error });
    }
    const { model, message, prompt_eval_count: inputTokens, eval_count: outputTokens } = parsed.data;
    const toolCalls = (message.tool_calls ?? []).map(call => ({
      name: call.function.name, arguments: call.function.arguments, ...(call.id && { id: call.id }),
    }));
    const result: ToolResponse = { model, content: message.content, toolCalls };
    if (inputTokens !== undefined && outputTokens !== undefined) {
      result.usage = { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens };
    }
    if (parsed.data.done_reason === 'length') {
      throw new LLMError('INVALID_RESPONSE', 'Ollama truncated the response', {
        stats: { attempts: 1, usageComplete: !!result.usage, ...(result.usage && { usage: result.usage }) },
      });
    }
    return result;
  }
}
