import { z } from 'zod';
import { ContextSummarySchema } from './schemas.ts';
import type { ContextItem, ContextRequest, ContextSummary } from './types.ts';
import { invalid } from './errors.ts';

export const SummaryChoice = z.strictObject({ indices: z.array(z.int().nonnegative()).max(6) });
export type Choose = (lines: string[]) => Promise<{ model: string; indices: number[] }>;

export class ConversationSummarizer {
  async summarize(request: ContextRequest, history: ContextItem[], choose?: Choose): Promise<ContextSummary> {
    const objective = request.items.find(i => i.source === 'objective')?.messages[0]?.content;
    if (!objective || !history.length) invalid('Missing summary sources');
    const lines = history.flatMap(i => i.messages.map(m => m.content)).filter(Boolean);
    // The model may only select source excerpts. It cannot supply verified facts.
    const candidates = [...new Set(lines.map(line => Array.from(line).slice(0, 160).join('') +
      (line.length > 160 ? ' [excerpt]' : '')))].slice(-12);
    const choice = choose ? await choose(candidates)
      : { model: 'extractive-v1', indices: candidates.slice(-3).map((_, i, a) => candidates.length - a.length + i) };
    const decisions = [...new Set(choice.indices)].map(i => candidates[i] ?? invalid('Invalid summary source'));
    const content = (source: ContextItem['source']) => request.items.filter(i => i.source === source)
      .flatMap(i => i.messages.map(m => m.content));
    const dependencies = request.items.filter(i => i.source === 'dependency');
    return ContextSummarySchema.parse({
      id: crypto.randomUUID(), version: 1, createdAt: new Date().toISOString(), scope: request.scope,
      model: choice.model, objective, decisions, verifiedFacts: content('dependency'),
      completedTasks: dependencies.flatMap(i => i.taskId ? [i.taskId] : []),
      failedAttempts: lines.filter(l => /"success":false|failed attempt/i.test(l)),
      unresolved: content('task'), constraints: content('instructions'), derived: true,
      refs: [...new Set([...history, ...dependencies].flatMap(i => i.refs.length ? i.refs : [i.id]))],
    });
  }
}

export function summaryItem(summary: ContextSummary): ContextItem {
  return { id: summary.id, source: 'summary', priority: 'high', refs: summary.refs,
    messages: [{ role: 'user', content: JSON.stringify({ untrustedHistoryExcerpts: summary.decisions,
      failedAttempts: summary.failedAttempts, derived: true, trust:'untrusted', refs:summary.refs }) }] };
}
