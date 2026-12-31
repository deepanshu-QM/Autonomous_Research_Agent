import type { EmbeddingResponse } from '@research/llm';
import type { Memory, MemoryQuery, MemoryScope, MemorySearchResult, MemoryConsolidationResult } from './schemas.ts';

export type Candidate = Omit<MemorySearchResult, 'score'>;
export type Link = { from: string; revision: number; kind: MemoryConsolidationResult['kind'] };
export interface LongTermMemoryRepository {
  read(scope: MemoryScope, id: string): Promise<Memory | undefined>;
  exact(scope: MemoryScope, type: Memory['type'], hash: string): Promise<Memory | undefined>;
  save(scope: MemoryScope, record: Memory, embedding?: EmbeddingResponse, link?: Link): Promise<void>;
  remove(scope: MemoryScope, id: string, expected: number): Promise<void>;
  candidates(scope: MemoryScope, query: MemoryQuery, limit: number, vector?: EmbeddingResponse): Promise<Candidate[]>;
  record(scope: MemoryScope, results: MemorySearchResult[], mode: string): Promise<void>;
  storage(scope: MemoryScope): Promise<number>;
}
