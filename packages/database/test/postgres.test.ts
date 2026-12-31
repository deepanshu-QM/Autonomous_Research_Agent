import {SecurityRepository} from '../src/index.ts';
import {ApprovalManager,ApprovalPending,type Binding} from '@research/security';
import { DatasetManager, EvaluationConfig, EvaluationRunner, ExperimentManager, presets, compare } from '@research/evaluation';
import { PostgresEvaluationRepository } from '../src/index.ts';
import { MemoryManager, type DraftMemory } from '@research/agent-core';
import { PostgresMemoryRepository } from '../src/index.ts';
import { embeddings, revisions, sources, retrievals, relationships } from '../src/memory-schema.ts';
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

  it('commits exactly one concurrent approval consumption and its audit event',async()=>{
    const runId=await manager.create('Approval race');
    const store=new SecurityRepository(client.db);
    const approvals=new ApprovalManager(store);
    const binding:Binding={runId,principal:{id:'dev',workspace:'test',roles:[]},
      resource:{owner:'dev',workspace:'test',target:'demo'},key:'first',tool:'calculator',operation:'add',
      args:{a:2,b:3},risk:'compute',version:1};
    await expect(approvals.authorize(binding)).rejects.toBeInstanceOf(ApprovalPending);
    const [pending]=await store.list(runId);
    const reviewer={id:'human',workspace:'test',roles:['approver']};
    expect(await approvals.decide({id:pending!.id,action:'approved'},reviewer)).toBe(true);
    const results=await Promise.all([approvals.authorize(binding),approvals.authorize(binding)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    await expect(client.db.execute(sql`delete from security_audit where run_id=${runId}`)).rejects.toThrow();
    expect((await store.history(runId)).map(e=>e.reason).sort()).toEqual(['approved','consumed','pending']);
  });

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

  it('isolates scopes and filters exact cosine, full text and hybrid candidates',async()=>{
    const store = new PostgresMemoryRepository(client.db);
    const scope = {kind:'user' as const,owner:crypto.randomUUID(),project:'test'};
    const identity = {model:'fixture',version:'1',dimensions:2};
    const provider = {identity,async embed(){return {...identity,vector:[1,0]};}};
    const mem = new MemoryManager(store,scope,provider,{consolidationLimit:2});
    const draft:DraftMemory = {type:'semantic',content:'Orchid deploy',source:'execution',verification:'verified',
      confidence:1,importance:1,subject:'release',refs:['a'],expires:null};
    const one = await mem.write(draft);
    const two = await mem.write({...draft,content:'Orchid publish',refs:['b']});
    expect((await mem.write(draft)).id).toBe(one.id);
    expect(await mem.duplicateCandidates(one.id)).toEqual([two.id]);
    expect((await mem.read(two.id))?.status).toBe('active');
    for (const mode of ['semantic','hybrid','lexical'] as const) {
      const rows = await mem.search({text:'Orchid',mode,source:'execution',verification:'verified',type:'semantic'});
      expect(rows.results).toHaveLength(2);
      if (mode !== 'lexical') expect(rows.results[0]?.semantic).toBeCloseTo(1);
    }
    for (const patch of [{owner:'other'},{project:'other'},{kind:'workspace' as const}]) {
      const other = new MemoryManager(store,{...scope,...patch},provider);
      expect(await other.read(one.id)).toBeUndefined();
      expect((await other.search({text:'Orchid'})).results).toHaveLength(0);
      await expect(store.remove(other.scope,one.id,1)).rejects.toThrow();
    }
    const incompatible = {...identity,dimensions:3,version:'2'};
    const alt = new MemoryManager(store,scope,{identity:incompatible,async embed(){return {...incompatible,vector:[1,0,0]};}});
    expect((await alt.search({text:'Orchid',mode:'semantic'})).results).toHaveLength(0);
    expect((await alt.search({text:'Orchid',mode:'hybrid'})).results.every(r=>!r.semantic)).toBe(true);
    expect((await mem.search({text:'Orchid',source:'model'})).results).toHaveLength(0);
    expect((await mem.search({text:'Orchid',until:new Date(0).toISOString()})).results).toHaveLength(0);
    expect((await mem.consolidate(one.id,two.id)).kind).toBe('conflict');
    expect((await mem.consolidate(one.id,two.id,true)).kind).toBe('superseded');
    expect((await mem.read(one.id))?.status).toBe('superseded');
    expect((await mem.read(two.id))?.refs).toEqual(['a','b']);
    await expect(mem.update(two.id,1,{importance:.5})).rejects.toThrow();
    expect(await mem.measureStorage()).toBeGreaterThan(0);
    await mem.delete(two.id);
    expect(await mem.read(two.id)).toBeUndefined();
    for (const t of [embeddings,revisions,sources,retrievals]) {
      expect(await client.db.select().from(t).where(eq(t.memoryId,two.id))).toHaveLength(0);
    }
    expect(await client.db.select().from(relationships).where(eq(relationships.target,two.id))).toHaveLength(0);
    const expired = await mem.write({...draft,expires:new Date(0).toISOString()});
    expect(expired.status).toBe('expired');
    expect((await mem.search({text:'Orchid'})).results).toHaveLength(0);
    await mem.delete(one.id);
    await mem.delete(expired.id);
  },30000);

  it('round trips experiment records, keeps task labels isolated and links durable evidence',async()=>{
    const store = new PostgresEvaluationRepository(client.db);
    const dataset = await new DatasetManager().load('packages/evaluation/datasets/benchmark-v1.jsonl');
    const runner = new EvaluationRunner({durable:manager,gateway:new LLMGateway(scenario('success'),10000)});
    const config = {settings:EvaluationConfig.parse({window:16000}),configs:[presets[2]!],
      suite:{id:'tiny',tasks:['arithmetic-001']},metadata:{model:'scripted'}};
    const report = await new ExperimentManager(runner,store).run(dataset,config);
    const saved = await store.load(report.experiment.id);
    expect(saved.results).toEqual(report.results);
    expect(saved.results[0]?.passed).toBe(false);
    const objective=saved.results[0]?.trace.objectiveId;
    expect(objective).toBeDefined();
    const history=await manager.latest(objective!);
    expect(history.data.run.objective).toBe(dataset.tasks[0]?.objective);
    expect(history.data.run.execution?.states.every(s=>s.status==='completed')).toBe(true);
    expect(compare(saved,saved,'planned','planned').success?.value).toBe(0);
    await expect(store.save(saved.results[0]!)).rejects.toThrow();
    await expect(new ExperimentManager(runner,store).run({...dataset,tasks:dataset.tasks.slice(0,1)},config)).rejects.toThrow();
  },60000);
});
