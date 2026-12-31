import { ApprovalPending,audit } from '@research/security';
import { guarded, classify } from '@research/reliability';
import { failure } from './errors.ts';
import type { ToolRegistry } from './registry.ts';
import type { ToolCall, ToolExecutionContext, ToolResult } from './types.ts';

export class ToolDispatcher {
  readonly registry: ToolRegistry;
  private readonly timeoutMs: number;

  constructor(registry: ToolRegistry, timeoutMs = 5000) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
      throw new RangeError('Invalid tool timeout');
    }
    this.registry = registry;
    this.timeoutMs = timeoutMs;
  }

  async execute(call: ToolCall, context: ToolExecutionContext): Promise<ToolResult> {
    const start = performance.now();
    const result = await guarded('tool',context.signal,s=>this.dispatch(call,{...context,signal:s},start),
      {toolId:crypto.randomUUID()}).catch((error:unknown)=>{
       if(error instanceof ApprovalPending)throw error;
       const category=classify(error).category;
       return failure(category==='backpressure'||category==='shutdown'||category==='open'?'BACKPRESSURE':category==='rate_limit'?'RATE_LIMIT':category==='timeout'?'TIMEOUT':context.signal.aborted?'CANCELLED':'EXECUTION_FAILED');
      });
    return { ...result, tool: call.name, durationMs: performance.now() - start };
  }

  private async dispatch(call: ToolCall, context: ToolExecutionContext, start: number) {
    if (context.signal.aborted) return failure('CANCELLED');
    const tool = this.registry.get(call.name);
    if (!tool) {
      await audit({kind:'denied',reason:'unknown_tool',decision:'deny'});
      return failure('UNKNOWN_TOOL');
    }

    const deadline = new AbortController();
    const reason = Symbol('timeout');
    const timer = setTimeout(() => deadline.abort(reason), this.timeoutMs);
    const signal = AbortSignal.any([context.signal, deadline.signal]);
    const stopped = () => failure(signal.reason === reason ? 'TIMEOUT' : 'CANCELLED');
    let onAbort: () => void;
    const aborted = new Promise<ReturnType<typeof failure>>(resolve => {
      onAbort = () => resolve(stopped());
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const pending = tool.invoke(call.arguments, { ...context, permissions: new Set(context.permissions), signal });
      const result = await Promise.race([pending, aborted]);
      if (performance.now() - start >= this.timeoutMs) deadline.abort(reason);
      return signal.aborted ? stopped() : result;
    } catch (error) {
      if(error instanceof ApprovalPending)throw error;
      return signal.aborted ? stopped() : failure('EXECUTION_FAILED');
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort!);
    }
  }
}
