import { z } from 'zod';
import type { Tool } from '../types.ts';

const inputSchema = z.strictObject({});
const outputSchema = z.strictObject({ iso: z.iso.datetime() });

export const currentDateTime: Tool<typeof inputSchema, typeof outputSchema> = {
  name: 'current_datetime',
  description: 'Get the current UTC date and time in ISO 8601 format. Takes no arguments.',
  risk: 'read', retrySafe: true,
  permissions: ['clock:read'],
  inputSchema,
  outputSchema,
  async execute() { return { iso: new Date().toISOString() }; },
};
