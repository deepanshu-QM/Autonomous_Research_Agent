import { z } from 'zod';
import { LLMError } from './errors.ts';
import type { GenerationStats, TokenUsage } from './types.ts';

export function toJsonSchema(schema: z.ZodType) {
  try {
    return z.toJSONSchema(schema, { unrepresentable: 'throw' });
  } catch (cause) {
    throw new LLMError('UNSUPPORTED_SCHEMA', 'Cannot convert schema to JSON Schema', { cause });
  }
}

export async function parseStructured<S extends z.ZodType>(content: string, schema: S): Promise<z.output<S>> {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch (cause) {
    throw new LLMError('INVALID_JSON', 'Model output is not JSON', { cause });
  }
  const result = await schema.safeParseAsync(value);
  if (!result.success) {
    throw new LLMError('SCHEMA_VALIDATION_ERROR', 'Model output failed schema validation', {
      cause: result.error,
    });
  }
  return result.data;
}

export function recordUsage(stats: GenerationStats, usage?: TokenUsage) {
  if (!usage) {
    stats.usageComplete = false;
    return;
  }
  const total = stats.usage ??= { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  total.inputTokens += usage.inputTokens;
  total.outputTokens += usage.outputTokens;
  total.totalTokens += usage.totalTokens;
}
