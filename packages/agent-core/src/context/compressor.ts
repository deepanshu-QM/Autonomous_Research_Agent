import { ToolObservationFilter } from './observation-filter.ts';
import type { ContextItem, CompressionResult } from './types.ts';

export class ContextCompressor {
  compress(input: ContextItem[], limit: number): CompressionResult {
    const filter = new ToolObservationFilter();
    const changed: string[] = [];
    const items = input.map(item => {
      const output = filter.filter(item, limit);
      if (output.messages.some((m, i) => m !== item.messages[i])) changed.push(item.id);
      return output;
    });
    return { items, changed };
  }
}
