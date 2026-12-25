export type LLMErrorCode =
  | 'INVALID_REQUEST'
  | 'CONNECTION_ERROR'
  | 'MODEL_NOT_FOUND'
  | 'INVALID_RESPONSE'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'PROVIDER_ERROR';

export class LLMError extends Error {
  readonly code: LLMErrorCode;

  constructor(code: LLMErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'LLMError';
    this.code = code;
  }
}
