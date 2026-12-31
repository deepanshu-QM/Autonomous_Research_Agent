import type { FaultCategory, FaultClassification } from './schemas.ts';
export class ReliabilityError extends Error {
  constructor(
    readonly category: FaultCategory,
    cause?: unknown,
  ) {
    super(category, { cause });
  }
}
export function retryAfter(header: string | null, now = Date.now()) {
  if (!header) return undefined;
  const delay = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
  return Number.isFinite(delay) ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, delay)) : undefined;
}
const codes: Record<string, FaultCategory> = {
  BACKPRESSURE: 'backpressure',
  RATE_LIMIT: 'rate_limit',
  TIMEOUT: 'timeout',
  TimeoutError: 'timeout',
  ETIMEDOUT: 'timeout',
  CANCELLED: 'cancelled',
  AbortError: 'cancelled',
  CONNECTION_ERROR: 'network',
  ENOTFOUND: 'network',
  ECONNRESET: 'network',
  ECONNREFUSED: 'network',
  EAI_AGAIN: 'network',
  TEMPORARY_PROVIDER_ERROR: 'network',
  PROVIDER_ERROR: 'provider',
  MODEL_NOT_FOUND: 'invalid_request',
  INVALID_REQUEST: 'invalid_request',
  INVALID_ARGUMENTS: 'arguments',
  PERMISSION_DENIED: 'authorization',
  INVALID_JSON: 'invalid_response',
  INVALID_RESPONSE: 'invalid_response',
  SCHEMA_VALIDATION_ERROR: 'invalid_response',
  INVALID_CONTEXT: 'context',
  CONTEXT_OVERFLOW: 'context',
  RESOURCE_EXHAUSTED: 'resource',
  ENOMEM: 'resource',
  EMFILE: 'resource',
  '57014': 'timeout',
  '40001': 'conflict',
  '40P01': 'conflict',
  '28P01': 'authentication',
  '42501': 'authorization',
  '53300': 'resource',
  '57P01': 'database',
  CONNECTION_CLOSED: 'database',
  CONNECTION_ENDED: 'database',
  CONNECTION_DESTROYED: 'database',
  CONNECT_TIMEOUT: 'database',
  AMBIGUOUS: 'ambiguous',
  BUDGET_EXHAUSTED: 'budget',
  deadline_exceeded: 'timeout',
};
export function classify(error: unknown, domain?: string): FaultClassification {
  let category: FaultCategory = 'unknown',
    status: number | undefined,
    retryAfterMs: number | undefined;
  let e = error;
  for (let i = 0; i < 6 && e && typeof e === 'object'; i++) {
    if (e instanceof ReliabilityError) {
      category = e.category;
      break;
    }
    const row = e as Record<string, unknown>;
    if (
      typeof row.retryAfterMs === 'number' &&
      Number.isSafeInteger(row.retryAfterMs) &&
      row.retryAfterMs >= 0
    )
      retryAfterMs = row.retryAfterMs;
    if (typeof row.status === 'number' && row.status >= 400 && row.status <= 599) {
      status = row.status;
      category =
        status === 401
          ? 'authentication'
          : status === 403
            ? 'authorization'
            : status === 429
              ? 'rate_limit'
              : status === 408
                ? 'timeout'
                : status >= 500
                  ? 'server'
                  : 'invalid_request';
      break;
    }
    const code = String(typeof row.code === 'string' ? row.code : (row.name ?? ''));
    if (Object.hasOwn(codes, code)) category = codes[code]!;
    else if (/^08...$/.test(code)) category = 'database';
    else if (/^max_/.test(code)) category = 'budget';
    if (category !== 'unknown' && category !== 'provider') break;
    e = row.cause;
  }
  if (domain === 'database' && category === 'network') category = 'database';
  const outage = ['network', 'provider', 'server', 'database', 'timeout'].includes(category);
  const transient =
    outage || ['conflict', 'rate_limit', 'open', 'backpressure', 'resource'].includes(category);
  const recoverable =
    ['network', 'server', 'database', 'timeout', 'conflict', 'rate_limit'].includes(category) &&
    !(error instanceof ReliabilityError && category === 'rate_limit');
  return {
    category,
    transient,
    recoverable,
    outage,
    ambiguous: category === 'ambiguous',
    status,
    retryAfterMs,
  };
}
