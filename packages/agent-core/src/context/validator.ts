import { invalid } from './errors.ts';
import type { ContextItem, ContextRequest } from './types.ts';

// Only curated model-facing data is allowed. Reject common credentials even inside nested JSON strings.
const secret = /(?:["']?(?:password|api[_-]?key|access[_-]?token|authorization|client_secret|postgres_password|lease_owner)["']?\s*[:=]\s*[^\s,}]+|bearer\s+[\w.-]+|:\/\/[^\s/:]+:[^\s@]+@|-----BEGIN [^-]*PRIVATE KEY-----)/i;
export function assertPublic(data: unknown) {
  if (secret.test(JSON.stringify(data).replaceAll('\\', ''))) invalid('Sensitive context rejected');
}

export class ContextValidator {
  validate(request: ContextRequest, selected: ContextItem[]) {
    const ids = new Set(selected.map(item => item.id));
    if (ids.size !== selected.length || !selected.length) invalid('Invalid context IDs');
    if (!selected.some(item => item.source === 'objective' && item.priority === 'mandatory')) invalid('Missing objective');
    for (const item of request.items) {
      if (item.priority !== 'mandatory') continue;
      const retained = selected.find(s => s.id === item.id);
      if (!retained || retained.priority !== 'mandatory' || retained.source !== item.source) invalid('Missing mandatory context');
      if (item.source !== 'observation' && JSON.stringify(item.messages) !== JSON.stringify(retained.messages)) {
        invalid('Changed mandatory context');
      }
    }
    for (const id of request.requiredDependencies) {
      if (!selected.some(item => item.source === 'dependency' && item.taskId === id && item.priority === 'mandatory')) {
        invalid('Missing required dependency');
      }
    }
    let started = false;
    for (const item of selected) {
      const [first, ...results] = item.messages;
      if (!first || first.role === 'tool') invalid('Invalid message order');
      if (['instructions', 'objective', 'task', 'dependency'].includes(item.source) && item.priority !== 'mandatory') {
        invalid('Critical item must be mandatory');
      }
      if (item.source === 'instructions' && first.role !== 'system') invalid('Invalid trusted role');
      if (item.source === 'objective' && first.role !== 'user') invalid('Invalid objective role');
      if (first.role === 'system') {
        if (started || item.source !== 'instructions' || item.priority !== 'mandatory') invalid('Untrusted system message');
      } else started = true;
      const calls = 'toolCalls' in first ? first.toolCalls : [];
      if (calls.length !== results.length) invalid('Incomplete tool group');
      const callIds = new Set<string>();
      calls.forEach((call, i) => {
        const result = results[i];
        if (result?.role !== 'tool' || result.name !== call.name || result.id !== call.id ||
          (call.id && callIds.has(call.id))) invalid('Inconsistent tool protocol');
        if (call.id) callIds.add(call.id);
      });
    }
    assertPublic([selected.map(i => i.messages), request.schemas]);
  }
}
