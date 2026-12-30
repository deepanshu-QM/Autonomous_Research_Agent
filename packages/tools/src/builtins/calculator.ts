import { z } from 'zod';
import type { Tool } from '../types.ts';

const inputSchema = z.strictObject({
  operation: z.enum(['add', 'subtract', 'multiply', 'divide']),
  a: z.number().finite(),
  b: z.number().finite(),
}).refine(({ operation, b }) => operation !== 'divide' || b !== 0);
const outputSchema = z.strictObject({ result: z.number().finite() });

export const calculator: Tool<typeof inputSchema, typeof outputSchema> = {
  name: 'calculator',
  description: 'Calculate a plus, minus, times or divided by b. Never divide by zero.',
  retrySafe: true,
  permissions: ['calculator:execute'],
  inputSchema,
  outputSchema,
  async execute({ operation, a, b }) {
    switch (operation) {
      case 'add': return { result: a + b };
      case 'subtract': return { result: a - b };
      case 'multiply': return { result: a * b };
      case 'divide': return { result: a / b };
    }
  },
};
