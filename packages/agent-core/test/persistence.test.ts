import {withSecurity,PolicyEngine,ApprovalManager,MemoryApprovals,ApprovalPending} from '@research/security';
import { describe, expect, it } from 'vitest';
import { AgentOrchestrator, CheckpointManager, MemoryRepository, Snapshot,
  type Claim, type RunStatus } from '../src/index.ts';
import { LLMGateway } from '@research/llm';
import { calculator, ToolDispatcher, ToolRegistry } from '@research/tools';
import { scenario } from '../../../apps/playground/src/scenario.ts';

class FaultStore extends MemoryRepository {
  fault?: (data: Snapshot) => boolean;
  async save(claim: Claim, data: Snapshot, status: RunStatus, checkpoint: boolean) {
    if (this.fault?.(data)) {
      delete this.fault;
      throw new Error('simulated crash');
    }
    await super.save(claim, data, status, checkpoint);
  }
}

function fixture(safety = 'safe', demo = 'success') {
  const repo = new FaultStore();
  const manager = new CheckpointManager(repo);
  const keys: string[] = [];
  const registry = new ToolRegistry();
  registry.register({ ...calculator, retrySafe: safety === 'safe', externallyIdempotent: safety === 'external',
    async execute(input, context) {
      keys.push(context.idempotencyKey!);
      return calculator.execute(input, context);
    } });
  const resume = (id: string) => new AgentOrchestrator({
    gateway: new LLMGateway(scenario(demo), 2000), dispatcher: new ToolDispatcher(registry),
    permissions: new Set(['calculator:execute']),
  }).resume(manager, id);
  return { repo, keys, manager, resume };
}

describe('durable execution', () => {
  it('prevents lease races, stale writes and terminal replay', async () => {
    let now = 0;
    const repo = new MemoryRepository(() => now);
    const manager = new CheckpointManager(repo);
    const id = await manager.create('example');
    const row = await repo.claim(id, 'owner1');
    await expect(repo.claim(id, 'owner2')).rejects.toThrow();
    now = 121000;
    expect((await repo.read(id)).status).toBe('interrupted');
    await repo.claim(id, 'owner2');
    const stale = { id, owner: 'owner1', version: 0 };
    await expect(repo.release(stale, 'cancelled')).rejects.toThrow();
    await repo.save({ ...stale, owner: 'owner2' }, Snapshot.parse(row.head), 'running', true);
    await expect(repo.release({ ...stale, owner: 'owner2' }, 'cancelled')).rejects.toThrow();
    await repo.release({ ...stale, owner: 'owner2', version: 1 }, 'cancelled');
    await expect(repo.claim(id, 'owner3')).rejects.toThrow();
  });

  it('restores completed tasks, messages and the original call allowance', async () => {
    const { repo, manager, resume, keys } = fixture();
    const id = await manager.create('example', { maxLLMCalls: 7 });
    repo.fault = data => data.attempts.length === 2;
    await expect(resume(id)).rejects.toThrow();
    const result = await resume(id);
    expect(result.answer).toBe('T1: 5\nT2: 10');
    expect(result.metrics.llm.inferenceCalls).toBe(7);
    expect(keys).toEqual([id + '/0/0', id + '/1/0']);
    expect(Snapshot.parse((await repo.read(id)).head).messages).toHaveLength(10);
    await expect(resume(id)).rejects.toThrow();
  });

  it('uses confirmed post-checkpoint observations without a second effect', async () => {
    const { repo, manager, resume, keys } = fixture('manual');
    const id = await manager.create('example', { maxToolCalls: 1 });
    repo.fault = data => data.pendingInference && data.tools.length === 1;
    await expect(resume(id)).rejects.toThrow();
    const result = await resume(id);
    expect(result.answer).toBe('T1: 5');
    expect(keys).toHaveLength(1);
    expect((await repo.read(id)).status).toBe('budget_exhausted');
  });

  it.each(['safe', 'external'])('reuses logical keys on ambiguous %s operations', async safety => {
    const { repo, manager, resume, keys } = fixture(safety);
    const id = await manager.create('example');
    repo.fault = data => data.attempts[0]?.operations[0]?.status === 'confirmed';
    await expect(resume(id)).rejects.toThrow();
    const result = await resume(id);
    expect(result.status).toBe('completed');
    expect(keys[1]).toBe(keys[0]);
    expect(result.metrics.tools.executions).toBe(3);
  });

  it('blocks an unresolved external effect without a trusted replay contract', async () => {
    const { repo, manager, resume, keys } = fixture('manual');
    const id = await manager.create('example');
    repo.fault = data => data.attempts[0]?.operations[0]?.status === 'confirmed';
    await expect(resume(id)).rejects.toThrow();
    await expect(resume(id)).rejects.toThrow(/reconciliation/);
    expect((await repo.read(id)).status).toBe('recovery_required');
    expect(keys).toHaveLength(1);
  });

  it('retains the active revision and completed dependencies', async () => {
    const { repo, manager, resume } = fixture('safe', 'replan');
    const id = await manager.create('example', { attemptsPerTask: 1 });
    repo.fault = data => data.attempts.length === 3;
    await expect(resume(id)).rejects.toThrow();
    const saved = Snapshot.parse((await repo.read(id)).head);
    expect(saved.run.revisions).toHaveLength(1);
    const registry = new ToolRegistry();
    registry.register(calculator);
    const result = await new AgentOrchestrator({ gateway: new LLMGateway(scenario('success'), 2000),
      dispatcher: new ToolDispatcher(registry), permissions: new Set(['calculator:execute']) }).resume(manager, id);
    expect(result.answer).toBe('T1: 5\nT2: 10');
    expect(result.revisions).toEqual(saved.run.revisions);
  });

  it('skips corrupt checkpoint versions and refuses a corrupt head', async () => {
    const { repo, manager, resume } = fixture();
    const id = await manager.create('example');
    const load = repo.checkpoints.bind(repo);
    repo.checkpoints = async key => [{ seq: 1, payload: { format: 99 } }, ...await load(key)];
    expect((await manager.latest(id)).version).toBe(0);
    const claim = repo.claim.bind(repo);
    repo.claim = async (key, owner) => ({ ...await claim(key, owner), head: {} });
    await expect(resume(id)).rejects.toThrow();
    expect((await repo.read(id)).status).toBe('recovery_required');
  });

  it('does not reset an expired deadline', async () => {
    const { repo, manager, resume } = fixture();
    const id = await manager.create('example', { maxDurationMs: 1 });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect((await resume(id)).terminationReason).toBe('deadline_exceeded');
    expect((await repo.read(id)).status).toBe('budget_exhausted');
  });
});

it('binds recovery to policy and principal, and cancellation prevents resumed execution',async()=>{
 const {manager,resume,keys}=fixture();
 const approvals=new ApprovalManager(new MemoryApprovals());
 const session={context:{principal:{id:'dev',workspace:'test',roles:[]},resource:{owner:'dev',workspace:'test',target:'demo'},
   runId:crypto.randomUUID() as string,capabilities:['calculator:execute'],remaining:3},
   approvals,policy:new PolicyEngine({version:1,rules:[{tool:'calculator',effect:'require_approval'}]}),audit:async()=>{}};
 const id=await withSecurity(session,()=>manager.create('Sum'));
 session.context.runId=id;
 await expect(withSecurity(session,()=>resume(id))).rejects.toBeInstanceOf(ApprovalPending);
 expect(keys).toEqual([]);
 await expect(resume(id)).rejects.toThrow('Security binding');
 await expect(withSecurity({...session,policy:new PolicyEngine({version:2,rules:[]})},()=>resume(id))).rejects.toThrow('Security binding');
 await withSecurity(session,()=>manager.cancel(id));
 await expect(withSecurity(session,()=>resume(id))).rejects.toThrow();
 expect(keys).toEqual([]);
});
