import type { ToolMessage } from '@research/llm';
import type { ContextItem, ContextRequest } from './types.ts';
import { invalid } from './errors.ts';

export class ContextBuilder {
  build(messages: readonly ToolMessage[], scope = 'local', refs: string[] = []): ContextRequest {
    const items: ContextItem[] = [];
    let objective = false;
    let toolIndex = 0;
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i]!;
      const id = scope + '/message/' + i;
      const group = [m];
      const sources: string[] = [];
      if (m.role === 'tool') invalid('Orphaned tool result');
      if ('toolCalls' in m) {
        for (const call of m.toolCalls) {
          const result = messages[++i];
          if (result?.role !== 'tool' || call.name !== result.name || call.id !== result.id) {
            invalid('Missing or mismatched tool result');
          }
          group.push(result);
          sources.push(refs[toolIndex] ?? scope + '/tool/' + toolIndex);
          toolIndex++;
        }
      }
      const source = m.role === 'system' ? 'instructions' : m.role === 'user' && !objective ? 'objective'
        : 'toolCalls' in m ? 'observation' : 'history';
      if (source === 'objective') objective = true;
      const required = source === 'instructions' || source === 'objective' || i === messages.length - 1;
      items.push({ id, source, priority: required ? 'mandatory' : source === 'observation' ? 'high' : 'medium',
        messages: group, refs: sources.length ? sources : [id] });
    }
    return { items, scope, requiredDependencies: [] };
  }
}
