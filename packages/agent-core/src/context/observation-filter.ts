import type { ContextItem } from './types.ts';

export class ToolObservationFilter {
  filter(item: ContextItem, limit: number): ContextItem {
    if (item.source !== 'observation') return item;
    const messages = item.messages.map((message, index) => {
      if (message.role !== 'tool' || new TextEncoder().encode(message.content).length <= limit) return message;
      let parsed: unknown;
      try { parsed = JSON.parse(message.content); } catch { return message; }
      if (!parsed || typeof parsed !== 'object' || !('success' in parsed) || parsed.success !== true ||
        !('output' in parsed) || !parsed.output || typeof parsed.output !== 'object' || Array.isArray(parsed.output)) return message;
      // Only explicitly ancillary text can be shortened. Unknown fields and all failures survive.
      const output: Record<string, unknown> = { ...parsed.output };
      const omitted: string[] = [];
      for (const field of ['debugLog', 'preview']) {
        if (typeof output[field] === 'string' && output[field].length > 64) {
          output[field] = Array.from(output[field]).slice(0, 48).join('') + '...';
          omitted.push(field);
        }
      }
      if (!omitted.length) return message;
      const content = JSON.stringify({ ...parsed, output, truncation: { omitted, ref: item.refs[index - 1] ?? item.id } });
      return content.length < message.content.length ? { ...message, content } : message;
    });
    return { ...item, messages };
  }
}
