import type { ContextConfig, ContextItem, ContextRequest, ContextSelectionResult } from './types.ts';

const priority = { mandatory: 4, high: 3, medium: 2, low: 1 };
export class ContextSelector {
  select(request: ContextRequest, config: ContextConfig, fits: (items: ContextItem[]) => boolean): ContextSelectionResult {
    const { items, taskId, requiredDependencies } = request;
    if (config.strategy === 'full') {
      const selected = fits(items) ? items : items.filter(i=>i.source !== 'memory');
      return { selected, omitted: items.filter(i=>!selected.includes(i)).map(i=>i.id) };
    }
    const keep = new Set(items.filter(i => i.priority === 'mandatory'));
    const ranked = items.filter(i => !keep.has(i)).reverse();
    const score = (i: ContextItem) => priority[i.priority] * 100 +
      (i.taskId && requiredDependencies.includes(i.taskId) ? 40 : 0) +
      (taskId && i.taskId === taskId ? 20 : 0) + (i.source === 'summary' ? 15 : i.source === 'observation' ? 10 : 0);
    if (config.strategy === 'sliding') ranked.splice(config.recentGroups);
    else ranked.sort((a, b) => score(b) - score(a)); // Stable sort keeps the newest tie.
    if (config.strategy === 'priority' || (config.strategy === 'compressed' && config.summary !== 'off')) {
      ranked.splice(config.recentGroups);
    }
    const order = new Map(items.map((item, index) => [item, index]));
    const seen = new Set<string>();
    for (const item of ranked) {
      const key = JSON.stringify([item.source, item.taskId, item.messages]);
      if (item.source === 'history' && seen.has(key) && config.strategy === 'compressed') continue;
      keep.add(item);
      if (!fits([...keep].sort((a, b) => order.get(a)! - order.get(b)!))) keep.delete(item);
      else seen.add(key);
    }
    return { selected: items.filter(i => keep.has(i)), omitted: items.filter(i => !keep.has(i)).map(i => i.id) };
  }
}
