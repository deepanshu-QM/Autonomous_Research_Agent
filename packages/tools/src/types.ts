import type { z } from 'zod';
import type { ToolExecutionError } from './errors.ts';

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: z.core.JSONSchema.JSONSchema;
}

export interface ToolCall {
  readonly name: string;
  readonly arguments: unknown;
  readonly id?: string;
}

export interface ToolExecutionContext {
  readonly permissions: ReadonlySet<string>;
  readonly signal: AbortSignal;
  readonly idempotencyKey?: string;
}

export interface Tool<I extends z.ZodType, O extends z.ZodType> {
  readonly name: string;
  readonly description: string;
  readonly enabled?: boolean;
  readonly risk?: import('@research/security').RiskLevel;
  readonly retrySafe?: boolean;
  readonly externallyIdempotent?: boolean;
  readonly permissions: readonly string[];
  readonly inputSchema: I;
  readonly outputSchema: O;
  execute(input: z.output<I>, context: ToolExecutionContext): Promise<z.input<O>>;
}

export type ToolResult<T = unknown> = { tool: string; durationMs: number } & (
  | { success: true; output: T }
  | { success: false; error: ToolExecutionError }
);
