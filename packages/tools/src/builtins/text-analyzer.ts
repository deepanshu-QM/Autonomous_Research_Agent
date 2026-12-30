import { z } from 'zod';
import type { Tool } from '../types.ts';

const inputSchema = z.strictObject({ text: z.string().max(100_000) });
const count = z.number().int().nonnegative();
const outputSchema = z.strictObject({ wordCount: count, characterCount: count, lineCount: count });

export const textAnalyzer: Tool<typeof inputSchema, typeof outputSchema> = {
  name: 'text_analyzer',
  description: 'Count words, Unicode code points and lines in the supplied text.',
  retrySafe: true,
  permissions: ['text:analyze'],
  inputSchema,
  outputSchema,
  async execute({ text }) {
    return {
      wordCount: text.match(/\S+/gu)?.length ?? 0,
      characterCount: Array.from(text).length,
      lineCount: text ? text.split(/\r\n|\r|\n/).length : 0,
    };
  },
};
