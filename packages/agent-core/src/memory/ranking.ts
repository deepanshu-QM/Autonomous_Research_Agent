import type { MemoryConfig, MemoryQuery, MemorySearchResult } from './schemas.ts';
import type { Candidate } from './repository.ts';

export function rank(c: Candidate, config: MemoryConfig, mode: MemoryQuery['mode'], now: number): MemorySearchResult {
  const { memory, lexical, semantic } = c;
  const w = config.weights;
  const ageDays = Math.max(0, now - Date.parse(memory.created)) / 86400000;
  const recency = 2 ** (-ageDays / 30);
  const s = mode === 'lexical' ? 0 : w.semantic;
  const l = mode === 'semantic' ? 0 : w.lexical;
  const total = s + l + w.importance + w.confidence + w.recency;
  const score = (s * semantic + l * lexical + w.importance * memory.importance +
    w.confidence * memory.confidence + w.recency * recency) / total;
  return { ...c, score: Math.min(1, score) };
}
