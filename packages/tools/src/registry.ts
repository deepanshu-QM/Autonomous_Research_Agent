import { z } from 'zod';
import type { Tool, ToolDefinition, ToolExecutionContext } from './types.ts';
import { failure } from './errors.ts';

const jsonValue = z.json();

function prepare<I extends z.ZodType, O extends z.ZodType>(tool: Tool<I, O>) {
  const { name, description, inputSchema, outputSchema } = tool;
  const permissions = [...tool.permissions];
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(name) || !description.trim() ||
      !permissions.length || permissions.some(p => !p.trim())) {
    throw new Error('Tools require a valid name, description and explicit permissions');
  }
  const parameters = z.toJSONSchema(inputSchema, { io: 'input', unrepresentable: 'throw' });
  if (parameters.type !== 'object') throw new Error('Tool input must be an object');
  const allowed = (grants: ReadonlySet<string>) => permissions.every(p => grants.has(p));

  // Keep schema inference inside the closure even when lookup uses a dynamic string.
  return Object.freeze({
    name,
    allowed,
    retrySafe: tool.retrySafe === true,
    externallyIdempotent: tool.externallyIdempotent === true,
    describe: (): ToolDefinition => ({ name, description, parameters: structuredClone(parameters) }),
    async invoke(args: unknown, context: ToolExecutionContext) {
      if (!allowed(context.permissions)) return failure('PERMISSION_DENIED');
      const input = await inputSchema.safeParseAsync(args);
      if (!input.success) return failure('INVALID_ARGUMENTS');
      context.signal.throwIfAborted();
      const value = await tool.execute(input.data, context);
      context.signal.throwIfAborted();
      const output = await outputSchema.safeParseAsync(value);
      if (!output.success || !jsonValue.safeParse(output.data).success) return failure('INVALID_OUTPUT');
      return { success: true, output: output.data } as const;
    },
  });
}

export class ToolRegistry {
  private readonly tools = new Map<string, ReturnType<typeof prepare>>();

  register<I extends z.ZodType, O extends z.ZodType>(tool: Tool<I, O>) {
    if (this.tools.has(tool.name)) throw new Error(`Duplicate tool: ${tool.name}`);
    this.tools.set(tool.name, prepare(tool));
  }

  get(name: string) { return this.tools.get(name); }
  list() { return Array.from(this.tools.values()); }
  describe() { return this.list().map(tool => tool.describe()); }
  describeAvailable(grants: ReadonlySet<string>) {
    return this.list().filter(tool => tool.allowed(grants)).map(tool => tool.describe());
  }
}
