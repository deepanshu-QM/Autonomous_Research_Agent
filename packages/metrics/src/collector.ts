import type { InferenceRecord, ToolRecord, Usage } from './types.ts';

export class MetricsCollector {
  private readonly start = performance.now();
  private readonly calls: InferenceRecord[] = [];
  private readonly toolRecords: ToolRecord[] = [];
  private readonly tools = { executions: 0, successes: 0, failures: 0, latencyMs: 0 };

  // A structured request can report usage even when output validation throws.
  recordInference(latencyMs: number, usage?: Usage) {
    this.calls.push({ latencyMs, ...(usage && { usage: { ...usage } }) });
  }

  async measureInference<T extends { usage?: Usage }>(infer: () => Promise<T>): Promise<T> {
    const start = performance.now();
    const record: InferenceRecord = { latencyMs: 0 };
    this.calls.push(record);
    try {
      const response = await infer();
      if (response.usage) record.usage = { ...response.usage };
      return response;
    } finally {
      record.latencyMs = performance.now() - start;
    }
  }

  recordTool(result: { tool?: string; success: boolean; durationMs: number }) {
    if (result.tool !== undefined) {
      this.toolRecords.push({ tool: result.tool, success: result.success, durationMs: result.durationMs });
    }
    this.tools.executions++;
    this.tools[result.success ? 'successes' : 'failures']++;
    this.tools.latencyMs += result.durationMs;
  }

  snapshot() {
    const known = this.calls.flatMap(call => call.usage ? [call.usage] : []);
    const usage = known.reduce((sum, next) => ({
      inputTokens: sum.inputTokens + next.inputTokens,
      outputTokens: sum.outputTokens + next.outputTokens,
      totalTokens: sum.totalTokens + next.totalTokens,
    }), { inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    return {
      llm: {
        inferenceCalls: this.calls.length,
        calls: structuredClone(this.calls),
        latencyMs: this.calls.reduce((sum, call) => sum + call.latencyMs, 0),
        usageComplete: known.length > 0 && known.length === this.calls.length,
        ...(known.length > 0 && usage),
      },
      tools: { ...this.tools },
      toolRecords: structuredClone(this.toolRecords),
      totalDurationMs: performance.now() - this.start,
    };
  }
}
