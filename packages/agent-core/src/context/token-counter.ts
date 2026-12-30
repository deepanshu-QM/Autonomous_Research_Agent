import type { ToolMessage } from '@research/llm';
import type { ModelContextProfile, TokenEstimate } from './types.ts';
import { TokenEstimateSchema } from './schemas.ts';

export interface TokenCounter {
  countText(text: string): TokenEstimate;
  countRequest(messages: readonly ToolMessage[], schemas?: unknown): TokenEstimate;
}

export interface ModelTokenizer {
  model: string;
  encode(text: string): ArrayLike<number>;
  render(messages: readonly ToolMessage[], schemas?: unknown): string;
}

export function tokenCounter(profile: ModelContextProfile, tokenizer?: ModelTokenizer): TokenCounter {
  const exact = profile.strategy === 'model' && tokenizer?.model === profile.model ? tokenizer : undefined;
  if (profile.strategy === 'model' && !exact) throw new Error('Matching tokenizer and chat template required');
  function countText(text: string): TokenEstimate {
    return TokenEstimateSchema.parse({ strategy: profile.strategy,
      tokens: exact ? exact.encode(text).length : new TextEncoder().encode(text).length });
  }
  return {
    countText,
    countRequest(messages, schemas) {
      if (exact) return countText(exact.render(messages, schemas));
      // Count serialized arguments and schemas plus role/template framing. This is an estimate.
      const serialized = JSON.stringify({ messages, schemas });
      return { strategy: 'bytes', tokens: countText(serialized).tokens + messages.length * 12 };
    },
  };
}
