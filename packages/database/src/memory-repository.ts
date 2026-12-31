import { databaseCall } from './reliable.ts';
import { checkCurrentDeadline } from '@research/reliability';
import { and, desc, eq, gte, inArray, lt, or, sql } from 'drizzle-orm';
import {
  MemorySchema, type Memory, type LongTermMemoryRepository, type MemoryScope, type MemoryQuery,
  type MemorySearchResult, type Link
} from '@research/agent-core';
import type { EmbeddingResponse } from '@research/llm';
import type { connect } from './client.ts';
import { memories as m, embeddings as e, relationships, retrievals, revisions, sources } from './memory-schema.ts';

const scoped = (s: MemoryScope) => and(eq(m.kind, s.kind), eq(m.owner, s.owner), eq(m.project, s.project));
const current = sql`(${m.expires} is null or ${m.expires} > now())`;
function decode(row: typeof m.$inferSelect) {
  return MemorySchema.parse({
    ...MemorySchema.parse(row.payload), status: row.status,
    accessed: row.accessed && new Date(row.accessed).toISOString()
  });
}

export class PostgresMemoryRepository implements LongTermMemoryRepository {
  constructor(private db: ReturnType<typeof connect>['db']) { }
  async read(s: MemoryScope, id: string) {
    return databaseCall('read',async()=>{
      const [row] = await this.db.select().from(m).where(and(scoped(s), eq(m.id, id)));
      return row?.payload ? decode(row) : undefined;
    });
  }
  async exact(s: MemoryScope, type: Memory['type'], hash: string) {
    return databaseCall('read',async()=>{
      const [row] = await this.db.select().from(m).where(and(scoped(s), eq(m.type, type), eq(m.hash, hash),
        inArray(m.status, ['active', 'unverified']), current));
      return row && decode(row);
    });
  }
  async save(s: MemoryScope, record: Memory, vector?: EmbeddingResponse, link?: Link) {
    return databaseCall('write',async()=>{
      const r = MemorySchema.parse(record);
      if (r.scope.kind !== s.kind || r.scope.owner !== s.owner || r.scope.project !== s.project) throw Error('Scope mismatch');
      const { id, type, content, hash, status, source, verification, revision, created, expires } = r;
      const values = { ...s, id, type, content, hash, status, source, verification, revision, created, expires, payload: r };
      await this.db.transaction(async tx => {
        if (revision === 1) {
          await tx.update(m).set({ status: 'expired' }).where(and(scoped(s), eq(m.hash, hash), eq(m.type, type),
            inArray(m.status, ['active', 'unverified']), sql`${m.expires} <= now()`));
          await tx.insert(m).values(values);
        } else {
          const rows = await tx.update(m).set(values).where(and(scoped(s), eq(m.id, id),
            eq(m.revision, revision - 1), inArray(m.status, ['active', 'unverified']), current)).returning({ id: m.id });
          if (!rows.length) throw Error('Stale memory');
        }
        await tx.insert(revisions).values({ memoryId: id, revision, payload: r });
        await tx.insert(sources).values(r.refs.map(reference => ({ memoryId: id, reference }))).onConflictDoNothing();
        if (vector || !r.embedding) await tx.delete(e).where(eq(e.memoryId, id));
        if (vector) {
          const { model, version, dimensions } = vector;
          if (model !== r.embedding?.model || version !== r.embedding.version || dimensions !== r.embedding.dimensions)
            throw Error('Invalid embedding metadata');
          await tx.insert(e).values({ memoryId: id, model, version, dimensions, embedding: vector.vector });
        }
        if (link) {
          const [old] = await tx.select().from(m).where(and(scoped(s), eq(m.id, link.from),
            eq(m.revision, link.revision), eq(m.status, 'active'), current)).for('update');
          if (!old || old.id === id) throw Error('Stale consolidation');
          const payload = { ...decode(old), status: 'superseded', revision: old.revision + 1 };
          await tx.update(m).set({ status: payload.status, revision: payload.revision, payload }).where(eq(m.id, old.id));
          await tx.insert(revisions).values({ memoryId: old.id, revision: payload.revision, payload });
          await tx.insert(relationships).values({ memoryId: old.id, target: id, kind: link.kind });
        }
        checkCurrentDeadline();
      });
    });
  }
  async remove(s: MemoryScope, id: string, expected: number) {
    return databaseCall('write',async()=>{
      await this.db.transaction(async tx => {
        const rows = await tx.update(m).set({ status: 'deleted', revision: expected + 1, content: null, hash: null, payload: null })
          .where(and(scoped(s), eq(m.id, id), eq(m.revision, expected))).returning({ id: m.id });
        if (!rows.length) throw Error('Stale memory');
        for (const table of [e, revisions, sources, retrievals]) await tx.delete(table).where(eq(table.memoryId, id));
        await tx.delete(relationships).where(or(eq(relationships.memoryId, id), eq(relationships.target, id)));
        checkCurrentDeadline();
      });
    });
  }
  async candidates(s: MemoryScope, q: MemoryQuery, limit: number, v?: EmbeddingResponse) {
    return databaseCall('read',async()=>{
      const terms = [...new Set(q.text.match(/[\p{L}\p{N}]+/gu))].slice(0, 64).join(' | ');
      const doc = sql`to_tsvector('simple',coalesce(${m.content},''))`;
      const query = sql`to_tsquery('simple',${terms})`;
      const lexical = terms && q.mode !== 'semantic'
        ? sql<number>`1 - 0.15 / (0.15 + ts_rank_cd(${doc},${query}))` : sql<number>`0`;
      const semantic = v ? sql<number>`case when ${e.model} = ${v.model} and ${e.version} = ${v.version}
        and ${e.dimensions} = ${v.dimensions} then greatest(0,least(1,1-(${e.embedding} <=> ${JSON.stringify(v.vector)}::vector))) else 0 end`
        : sql<number>`0`;
      const filters = and(scoped(s), eq(m.status, 'active'), current, q.type && eq(m.type, q.type),
        q.source && eq(m.source, q.source), q.verification && eq(m.verification, q.verification),
        q.since ? gte(m.created, q.since) : undefined, q.until ? lt(m.created, q.until) : undefined);
      const select = (byVector: boolean) => this.db.select({ row: m, lexical, semantic }).from(m)
        .leftJoin(e, eq(e.memoryId, m.id)).where(and(filters, byVector ? sql`${semantic} > 0` : sql`${doc} @@ ${query}`))
        .orderBy(desc(byVector ? semantic : lexical), m.id).limit(limit);
      const rows = [...(terms && q.mode !== 'semantic' ? await select(false) : []), ...(v ? await select(true) : [])];
      return [...new Map(rows.map(r => [r.row.id, { memory: decode(r.row), lexical: Number(r.lexical), semantic: Number(r.semantic) }])).values()];
    });
  }
  async record(s: MemoryScope, results: MemorySearchResult[], mode: string) {
    return databaseCall('write',async()=>{
      await this.db.transaction(async tx => {
        for (const { memory, score, semantic, lexical } of [...results].sort((a, b) => a.memory.id.localeCompare(b.memory.id))) {
          const rows = await tx.update(m).set({ accessed: sql`now()` }).where(and(scoped(s), eq(m.id, memory.id),
            eq(m.revision, memory.revision), eq(m.status, 'active'), current)).returning({ id: m.id });
          if (!rows.length) throw Error('Memory changed during search');
          await tx.insert(retrievals).values({ memoryId: memory.id, mode, signals: { score, semantic, lexical } });
        }
        checkCurrentDeadline();
      });
    });
  }
  async storage(s: MemoryScope) {
    return databaseCall('read',async()=>{
      const [row] = await this.db.select({ bytes: sql<number>`coalesce(sum(pg_column_size(${m.payload}) + coalesce(pg_column_size(${e.embedding}),0)),0)` })
        .from(m).leftJoin(e, eq(e.memoryId, m.id)).where(scoped(s));
      return Number(row?.bytes);
    });
  }
}
