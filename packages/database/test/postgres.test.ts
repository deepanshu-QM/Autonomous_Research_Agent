import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { contextConfig, AgentOrchestrator, CheckpointManager, Snapshot } from '@research/agent-core';
import { LLMGateway } from '@research/llm';
import { ToolDispatcher, ToolRegistry, calculator } from '@research/tools';
import { scenario } from '../../../apps/playground/src/scenario.ts';
import { connect, PostgresRepository } from '../src/index.ts';
import { summaries, runs, checkpoints, attempts, operations, tasks, dependencies, events, messages, plans } from '../src/schema.ts';

describe.skipIf(process.env.RUN_POSTGRES_TESTS !== '1')('PostgreSQL durability', () => {
  let client: ReturnType<typeof connect>;
  let repo: PostgresRepository;
  let manager: CheckpointManager;
  beforeAll(async () => {
    if (!process.env.POSTGRES_DB?.endsWith('_test')) throw new Error('Use a dedicated database ending in _test');
    client = connect(process.env);
    await client.health();
    await client.migrate();
    repo = new PostgresRepository(client.db);
    manager = new CheckpointManager(repo);
  }, 30000);
  afterAll(async () => { await client?.close(); });

  it('elects one owner, rejects stale versions and fences the expired owner', async () => {
    const id = await manager.create('race');
    const owners = [crypto.randomUUID(), crypto.randomUUID()];
    const claims = await Promise.allSettled(owners.map(owner => repo.claim(id, owner)));
    expect(claims.filter(c => c.status === 'fulfilled')).toHaveLength(1);
    const owner = owners[claims.findIndex(c => c.status === 'fulfilled')]!;
    const claim = { id, owner, version: 0 };
    const data = Snapshot.parse((await repo.read(id)).head);
    await repo.save(claim, data, 'running', true);
    await expect(repo.save(claim, data, 'running', true)).rejects.toThrow();
    await client.db.update(runs).set({ lease: sql`clock_timestamp() - interval '1 second'` }).where(eq(runs.id, id));
    expect((await repo.read(id)).status).toBe('interrupted');
    const other = crypto.randomUUID();
    await repo.claim(id, other);
    await expect(repo.release({ ...claim, version: 1 }, 'cancelled')).rejects.toThrow();
    await repo.release({ id, owner: other, version: 1 }, 'cancelled');
  }, 20000);

  it('rolls back a version update if the relational projection violates a foreign key', async () => {
    const id = await manager.create('rollback');
    const owner = crypto.randomUUID();
    const data = Snapshot.parse((await repo.claim(id, owner)).head);
    data.messages.push({ attempt: id + '/absent', message: {} });
    await expect(repo.save({ id, owner, version: 0 }, data, 'running', true)).rejects.toThrow();
    expect((await repo.read(id)).version).toBe(0);
    expect(await repo.checkpoints(id)).toHaveLength(1);
    await repo.release({ id, owner, version: 0 }, 'interrupted');
  });

  it('resumes T2 on a new connection after losing the worker following T1', async () => {
    const id = await manager.create('resume');
    const registry = new ToolRegistry();
    registry.register(calculator);
    const agent = () => new AgentOrchestrator({
      gateway: new LLMGateway(scenario('success'), 3000), dispatcher: new ToolDispatcher(registry),
      permissions: new Set(['calculator:execute']),
    });
    class Interrupted extends PostgresRepository {
      override async save(...args: Parameters<PostgresRepository['save']>) {
        if (args[1].attempts.length === 2) throw new Error('worker interruption');
        return super.save(...args);
      }
    }
    const first = connect(process.env);
    try {
      await expect(agent().resume(new CheckpointManager(new Interrupted(first.db)), id)).rejects.toThrow();
    } finally { await first.close(); }
    expect((await repo.read(id)).status).toBe('interrupted');
    const result = await agent().resume(manager, id);
    expect(result.answer).toBe('T1: 5\nT2: 10');
    expect(result.metrics.llm.inferenceCalls).toBe(7);
    expect((await repo.read(id)).status).toBe('completed');
    for (const [table, expected] of [[plans, 1], [tasks, 2], [dependencies, 1], [attempts, 2],
      [messages, 10], [events, result.events.length]] as const) {
      expect(await client.db.select().from(table).where(eq(table.runId, id))).toHaveLength(expected);
    }
    const records = await client.db.select().from(operations).innerJoin(attempts, eq(attempts.key, operations.attempt))
      .where(eq(attempts.runId, id));
    expect(records).toHaveLength(2);
    expect(await client.db.select().from(checkpoints).where(eq(checkpoints.runId, id))).toHaveLength(7);
  }, 30000);

  it('preserves summary provenance and original history across an interrupted run', async () => {
    const id = await manager.create('Add 2 and 3 then double it');
    const registry = new ToolRegistry();
    registry.register(calculator);
    const provider = scenario('success');
    const original = provider.generateWithTools!.bind(provider);
    let step = 0;
    provider.generateWithTools = async request => {
      if (++step <= 3) return { model: 'scripted', content: step + ' old record '.repeat(50),
        toolCalls: [{ name: 'calculator', arguments: { operation: 'add', a: 2, b: 3 } }] };
      return original(request);
    };
    const agent = () => new AgentOrchestrator({ gateway: new LLMGateway(provider, 3000),
      dispatcher: new ToolDispatcher(registry), permissions: new Set(['calculator:execute']),
      context: { config: { ...contextConfig(), recentGroups: 1, summary: 'extract' } } });
    class Interrupt extends PostgresRepository {
      override async save(...args: Parameters<PostgresRepository['save']>) {
        if (args[1].attempts.length === 2) throw new Error('stop after summary');
        await super.save(...args);
      }
    }
    await expect(agent().resume(new CheckpointManager(new Interrupt(client.db)), id)).rejects.toThrow();
    const saved = (await manager.latest(id)).data;
    expect(saved.summaries).toHaveLength(1);
    expect(saved.summaries[0]?.refs).toContain(id + '/0/0');
    const result = await agent().resume(manager, id);
    expect(result.status).toBe('completed');
    const fresh = (await manager.latest(id)).data;
    expect(fresh.messages.slice(0, saved.messages.length)).toEqual(saved.messages);
    expect(fresh.summaries).toEqual(saved.summaries);
    expect(await client.db.select().from(summaries).where(eq(summaries.runId, id))).toHaveLength(1);
  }, 30000);
});
