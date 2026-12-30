import { ContextBudgetManager } from './budget-manager.ts';
import { ContextCompressor } from './compressor.ts';
import { ContextError, invalid } from './errors.ts';
import { ContextConfigSchema, ContextRequestSchema } from './schemas.ts';
import { ContextSelector } from './selector.ts';
import { ConversationSummarizer, summaryItem, type Choose } from './summarizer.ts';
import { tokenCounter, type TokenCounter } from './token-counter.ts';
import { ContextValidator } from './validator.ts';
import type { ContextConfig, ContextItem, ContextMetrics, ContextRequest, ContextAssemblyResult } from './types.ts';

export class ContextAssembler {
  readonly config: ContextConfig;
  constructor(config: ContextConfig, private counter: TokenCounter = tokenCounter(config.profile)) {
    this.config = ContextConfigSchema.parse(config);
  }

  async assemble(input: ContextRequest, phase = 'execution', signal?: AbortSignal, choose?: Choose):
    Promise<ContextAssemblyResult> {
    signal?.throwIfAborted();
    const start = performance.now();
    const parsed = ContextRequestSchema.safeParse(input);
    if (!parsed.success) invalid('Invalid context request');
    const request = parsed.data;
    const config = this.config;
    const budget = new ContextBudgetManager().calculate(config.profile);
    const validator = new ContextValidator();
    validator.validate(request, request.items);
    const measure = (items: ContextItem[]) => budget.overhead +
      this.counter.countRequest(items.flatMap(i => i.messages), request.schemas).tokens;
    const fits = (items: ContextItem[]) => measure(items) <= budget.available;
    const estimatedBefore = measure(request.items);
    const compressed = config.strategy === 'compressed'
      ? new ContextCompressor().compress(request.items, config.observationBytes)
      : { items: request.items, changed: [] };
    const selector = new ContextSelector();
    let selection = selector.select({ ...request, items: compressed.items }, config, fits);
    const result: ContextAssemblyResult = {
      budget, messages: [], metrics: {
        phase, estimatedBefore, estimatedAfter: 0, compressionRatio: 1, utilization: 0,
        selected: [], omitted: [], changed: compressed.changed, summaryCalls: 0,
        summaryMs: 0, assemblyMs: 0, overflow: false,
      },
    };
    const metrics = result.metrics;
    const omitted = new Set(selection.omitted);
    const retained = new Set(selection.selected.map(i => JSON.stringify(i.messages)));
    const history = compressed.items.filter(i => omitted.has(i.id) &&
      (i.source === 'history' || i.source === 'observation') && !retained.has(JSON.stringify(i.messages)));
    const eligible = config.strategy === 'compressed' && config.summary !== 'off' &&
      !request.items.some(i => i.source === 'summary') && history.length > 0;
    if (eligible && fits(selection.selected) && (config.summary === 'extract' || choose)) {
      const began = performance.now();
      const model = config.summary === 'model' ? choose : undefined;
      const summary = await new ConversationSummarizer().summarize(request, history, model);
      signal?.throwIfAborted();
      metrics.summaryCalls = model ? 1 : 0;
      metrics.summaryMs = performance.now() - began;
      const item = summaryItem(summary);
      if (measure([item]) < measure(history)) {
        const items = [...selection.selected];
        const position = items.findIndex(i => i.source === 'objective') + 1;
        items.splice(position, 0, item);
        const updated = selector.select({ ...request, items }, config, fits);
        if (updated.selected.includes(item)) {
          selection = updated;
          result.summary = summary;
        }
      }
    }
    const selected = selection.selected;
    metrics.selected = selected.map(i => i.id);
    const kept = new Set(metrics.selected);
    metrics.omitted = request.items.filter(i => !kept.has(i.id)).map(i => i.id);
    metrics.estimatedAfter = measure(selected);
    metrics.compressionRatio = metrics.estimatedAfter / Math.max(1, estimatedBefore);
    metrics.utilization = metrics.estimatedAfter / budget.available;
    metrics.assemblyMs = Math.max(0, performance.now() - start - metrics.summaryMs);
    if (metrics.estimatedAfter > budget.available) {
      metrics.overflow = true;
      throw new ContextError('CONTEXT_OVERFLOW', 'Context exceeds input capacity',
        { required: metrics.estimatedAfter, available: budget.available, metrics });
    }
    validator.validate(request, selected);
    result.messages = selected.flatMap(i => i.messages);
    return result;
  }
}

export function actual(metrics: ContextMetrics, usage?: { inputTokens: number; outputTokens: number }) {
  if (!usage) return;
  metrics.actualInput = usage.inputTokens;
  metrics.output = usage.outputTokens;
  metrics.estimationError = metrics.estimatedAfter - usage.inputTokens;
}
