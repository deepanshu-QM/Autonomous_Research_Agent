import { LLMError } from '@research/llm';
import type { ContextMetrics } from './types.ts';

export class ContextError extends LLMError {
  constructor(code: 'CONTEXT_OVERFLOW' | 'INVALID_CONTEXT', message: string,
    readonly details?: { required: number; available: number; metrics: ContextMetrics }) {
    super(code, message, { stats: { attempts: 0, usageComplete: false } });
  }
}
export function invalid(reason: string): never { throw new ContextError('INVALID_CONTEXT', reason); }
