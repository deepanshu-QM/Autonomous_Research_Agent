import type { z } from 'zod';

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMRequest {
  messages: readonly LLMMessage[];
  signal?: AbortSignal;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface LLMResponse {
  content: string;
  model: string;
  usage?: TokenUsage;
}

export interface LLMProvider {
  generate(request: LLMRequest): Promise<LLMResponse>;
  generateWithSchema?(
    request: LLMRequest,
    schema: z.core.JSONSchema.JSONSchema,
    options: { thinking: boolean },
  ): Promise<LLMResponse>;
}

export interface StructuredGenerationOptions {
  maxRetries?: number;
  thinking?: boolean;
}

export interface GenerationStats {
  attempts: number;
  usage?: TokenUsage;
  usageComplete: boolean;
}

export interface StructuredLLMResponse<T> extends GenerationStats {
  data: T;
  model: string;
}
