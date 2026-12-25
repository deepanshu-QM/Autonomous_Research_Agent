import { LLMError } from './errors.ts';
import type { LLMProvider, LLMRequest, LLMResponse } from './types.ts';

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
    if (!request.messages.length) {
      throw new LLMError('INVALID_REQUEST', 'At least one message is required');
    }

    const deadline = new AbortController();
    const signal = request.signal
      ? AbortSignal.any([request.signal, deadline.signal])
      : deadline.signal;
    const timeout = new LLMError('TIMEOUT', 'Generation timed out');
    const timer = setTimeout(() => deadline.abort(timeout), this.timeoutMs);
    try {
      signal.throwIfAborted();
      const result = await this.provider.generate({ ...request, signal });
      signal.throwIfAborted();
      return result;
    } catch (cause) {
      if (!signal.aborted) throw cause;
      if (signal.reason === timeout) throw timeout;
      throw new LLMError('CANCELLED', 'Generation cancelled', { cause });
    } finally {
      clearTimeout(timer);
    }
  }
}
