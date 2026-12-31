import {hasSecret,audit} from '@research/security';
import { guarded } from '@research/reliability';
import { LLMError } from './errors.ts';
import type { z } from 'zod';
import { parseStructured, toJsonSchema, recordUsage } from './structured.ts';
import type {
  GenerationStats, LLMProvider, LLMRequest, LLMResponse,
  ToolRequest, ToolResponse,
  StructuredGenerationOptions, StructuredLLMResponse,
} from './types.ts';

export class LLMGateway {
  private readonly provider: LLMProvider;
  private readonly timeoutMs: number;

  constructor(provider: LLMProvider, timeoutMs: number) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
      throw new RangeError('Invalid timeout in milliseconds');
    }
    this.provider = provider;
    this.timeoutMs = timeoutMs;
  }

  async generate(request: LLMRequest): Promise<LLMResponse> {
    return this.withDeadline(request, signal => this.provider.generate({ ...request, signal }));
  }

  async generateWithTools(request: ToolRequest): Promise<ToolResponse> {
    return this.withDeadline(request, signal => {
      if (!this.provider.generateWithTools) {
        throw new LLMError('TOOL_CALLING_UNSUPPORTED', 'Provider lacks native tool calling');
      }
      return this.provider.generateWithTools({ ...request, signal });
    });
  }

  async generateStructured<S extends z.ZodType>(
    request: LLMRequest,
    schema: S,
    options: StructuredGenerationOptions = {},
  ): Promise<StructuredLLMResponse<z.output<S>>> {
    const stats: GenerationStats = { attempts: 0, usageComplete: true };
    let responses = 0;
    try {
      return await this.withDeadline(request, async (signal, checkDeadline) => {
        const { maxRetries = 2, thinking = false } = options;
        if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 2) {
          throw new LLMError('INVALID_REQUEST', 'maxRetries must be 0, 1 or 2');
        }
        if (!this.provider.generateWithSchema) {
          throw new LLMError('STRUCTURED_OUTPUT_UNSUPPORTED', 'Provider lacks structured generation');
        }
        const format = toJsonSchema(schema);
        let messages = request.messages;
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          checkDeadline();
          stats.attempts++;
          const response = await this.provider.generateWithSchema({ messages, signal }, format, { thinking });
          checkDeadline();
          responses++;
          recordUsage(stats, response.usage);
          try {
            const data = await parseStructured(response.content, schema);
            return { data, model: response.model, ...stats };
          } catch (error) {
            checkDeadline();
            if (!(error instanceof LLMError) || attempt === maxRetries ||
                (error.code !== 'INVALID_JSON' && error.code !== 'SCHEMA_VALIDATION_ERROR')) throw error;
            // Never copy untrusted model output into the corrective instruction.
            const content = error.code === 'INVALID_JSON'
              ? 'Return only valid JSON without Markdown or commentary.'
              : 'Correct the JSON to satisfy all required fields, types and constraints.';
            messages = [...request.messages, { role: 'user', content }];
          }
        }
        throw new Error('Unreachable retry state');
      });
    } catch (error) {
      if (!(error instanceof LLMError)) throw error;
      if (responses < stats.attempts && error.stats?.usage) {
        recordUsage(stats, error.stats.usage);
        responses++;
      }
      if (responses === 0 || responses < stats.attempts) stats.usageComplete = false;
      throw new LLMError(error.code, error.message, { cause: error, stats });
    }
  }

  private async withDeadline<T>(
    request: LLMRequest | ToolRequest,
    run: (signal: AbortSignal, checkDeadline: () => void) => Promise<T>,
  ): Promise<T> {
    if (!request.messages.length) {
      throw new LLMError('INVALID_REQUEST', 'At least one message is required');
    }

    const deadline = new AbortController();
    const signal = request.signal
      ? AbortSignal.any([request.signal, deadline.signal])
      : deadline.signal;
    const timeout = new LLMError('TIMEOUT', 'Generation timed out');
    const expiresAt = performance.now() + this.timeoutMs;
    const checkDeadline = () => {
      if (performance.now() >= expiresAt) deadline.abort(timeout);
      signal.throwIfAborted();
    };
    const timer = setTimeout(() => deadline.abort(timeout), this.timeoutMs);
    let onAbort: () => void;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      signal.throwIfAborted();
      if(hasSecret(request.messages)){await audit({kind:'sensitive',reason:'prompt',decision:'deny'});throw Error('Sensitive prompt')}
      const result = await Promise.race([guarded('inference',signal,s=>run(s,checkDeadline)), aborted]);
      checkDeadline();
      if(hasSecret(result)){await audit({kind:'sensitive',reason:'output',decision:'deny'});throw Error('Sensitive response')}
      return result;
    } catch (cause) {
      if (!signal.aborted) throw cause;
      if (signal.reason === timeout) throw timeout;
      throw new LLMError('CANCELLED', 'Generation cancelled', { cause });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort!);
    }
  }
}
