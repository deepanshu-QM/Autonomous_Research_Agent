import type { GenerationStats } from './types.ts';

export type LLMErrorCode =
  | 'CONTEXT_OVERFLOW'
  | 'INVALID_CONTEXT'
  | 'TOOL_CALLING_UNSUPPORTED'
  | 'INVALID_JSON'
  | 'SCHEMA_VALIDATION_ERROR'
  | 'STRUCTURED_OUTPUT_UNSUPPORTED'
  | 'UNSUPPORTED_SCHEMA'
  | 'INVALID_REQUEST'
  | 'CONNECTION_ERROR'
  | 'MODEL_NOT_FOUND'
  | 'INVALID_RESPONSE'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'PROVIDER_ERROR';

export class LLMError extends Error {
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly code: LLMErrorCode;
  readonly stats?: GenerationStats;

  constructor(code: LLMErrorCode, message: string, options?: ErrorOptions & { stats?: GenerationStats; status?: number; retryAfterMs?: number | undefined }) {
    super(message, options);
    this.name = 'LLMError';
    this.code = code;
    if(options?.status!==undefined)this.status=options.status;
    if(options?.retryAfterMs!==undefined)this.retryAfterMs=options.retryAfterMs;
    if (options?.stats) this.stats = options.stats;
  }
}
