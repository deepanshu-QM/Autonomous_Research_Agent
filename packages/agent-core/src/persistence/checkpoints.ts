import {guardInput,securityBinding,currentSecurity,hasSecret} from '@research/security';
import { detached } from '@research/reliability';
import { z } from 'zod';
import { OrchestratorConfigSchema } from '../orchestration/schemas.ts';
import type { ObjectiveResult, OrchestratorConfig } from '../orchestration/types.ts';
import { leaseMs, stale, type Claim, type RunRepository } from './repository.ts';
import { type RunStatus, Snapshot, restoreScheduler } from './state.ts';

export const stable = (value: unknown): string => JSON.stringify(value, (_, item: unknown) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);

export async function initialSnapshot(objective: string, config: Partial<OrchestratorConfig> = {}) {
    await guardInput(objective);
    const limits = OrchestratorConfigSchema.parse(config);
    const id = currentSecurity()?.context.runId ?? crypto.randomUUID();
    return Snapshot.parse({
      securityBinding:securityBinding(), format: 1, limits, deadline: Date.now() + limits.maxDurationMs,
      run: { id, objective: z.string().trim().min(1).max(8000).parse(objective), attempts: [], revisions: [], events: [] },
      attempts: [], messages: [], calls: [], tools: [], pendingInference: false,
      stats: { planningMs: 0, executionMs: 0, evaluationMs: 0, planningCalls: 0, retries: 0,
        replans: 0, taskSuccesses: 0, taskFailures: 0 },
    });
  }

export class CheckpointManager {
  constructor(readonly repository: RunRepository) {}

  async create(objective:string,config:Partial<OrchestratorConfig>={}){
    const data=await initialSnapshot(objective,config);
    await this.repository.create(data);
    return data.run.id;
  }

  async latest(id: string) {
    for (const item of await this.repository.checkpoints(id)) {
      const parsed = Snapshot.safeParse(item.payload);
      if (parsed.success && parsed.data.run.id === id) return { version: item.seq, data: parsed.data };
    }
    throw new Error('No valid checkpoint');
  }

  async cancel(id: string) {
    const rowBefore=Snapshot.safeParse((await this.repository.read(id)).head);
    if(rowBefore.success&&(rowBefore.data.securityBinding!==securityBinding()||
      (currentSecurity()&&currentSecurity()?.context.runId!==id)))throw Error('Security binding mismatch');
    const owner = crypto.randomUUID();
    const row = await this.repository.claim(id, owner);
    const claim = { id, version: row.version, owner };
    const parsed = Snapshot.safeParse(row.head);
    if (!parsed.success || parsed.data.attempts.some(a =>
      a.operations.some(op => op.status !== 'confirmed' && op.safety !== 'safe'))) {
      await this.repository.release(claim, 'recovery_required');
      throw new Error('Reconciliation required before cancellation');
    }
    try{await currentSecurity()?.approvals?.cancelRun(id)}
    catch(error){await this.repository.release(claim,'interrupted');throw error}
    const data = parsed.data;
    for (const entry of data.attempts) if (entry.status === 'running') entry.status = 'interrupted';
    for (const state of data.run.execution?.states ?? []) {
      if (['pending', 'running', 'ready'].includes(state.status)) state.status = 'cancelled';
    }
    data.run.events.push({ type: 'objective.cancelled',
      elapsedMs: Math.max(0, Date.now() - data.deadline + data.limits.maxDurationMs) });
    await this.repository.save(claim, data, 'cancelled', true);
  }

  async resume(id: string, allowed: Set<string>, execute: (session: Session) => Promise<ObjectiveResult>) {
    const snapshot=Snapshot.safeParse((await this.repository.read(id)).head);
    if(snapshot.success&&(snapshot.data.securityBinding!==securityBinding()||(currentSecurity()&&currentSecurity()?.context.runId!==id)))throw Error('Security binding mismatch');
    const owner = crypto.randomUUID();
    const row = await this.repository.claim(id, owner);
    const claim = { id, owner, version: row.version };
    let session: Session | undefined;
    try {
      const checkpoint = await this.latest(id);
      // The head is a full transactional projection including writes after the last checkpoint.
      const data = Snapshot.parse(row.head);
      const base = checkpoint.data;
      if(data.securityBinding!==base.securityBinding||data.securityBinding!==securityBinding()||
          (currentSecurity()&&currentSecurity()?.context.runId!==id)||hasSecret(data))throw Error('Security binding mismatch');
      await guardInput(data.run.objective);
      if (data.run.id !== id || data.run.objective !== row.objective || checkpoint.version > row.version ||
          (base.memoryBinding !== undefined && base.memoryBinding !== data.memoryBinding) ||
          stable(data.limits) !== stable(base.limits) || data.deadline !== base.deadline ||
          stable(data.summaries.slice(0, base.summaries.length)) !== stable(base.summaries) ||
          data.calls.length < base.calls.length || data.tools.length < base.tools.length ||
          data.attempts.length < base.attempts.length || data.run.revisions.length < base.run.revisions.length ||
          stable(data.run.events.slice(0, base.run.events.length)) !== stable(base.run.events) || data.final) {
        throw new Error('Inconsistent recovery history');
      }
      for (const state of base.run.execution?.states ?? []) {
        if (state.status === 'completed' &&
          stable(data.run.execution?.states.find(s => s.taskId === state.taskId)) !== stable(state)) {
          throw new Error('Completed result changed');
        }
      }
      if (data.calls.length > data.limits.maxLLMCalls || data.tools.length > data.limits.maxToolCalls ||
          data.attempts.length > data.limits.maxTaskAttempts || data.stats.replans > data.limits.maxRevisions ||
          data.stats.planningCalls > data.limits.maxPlanningCalls ||
          data.stats.planningCalls < base.stats.planningCalls || data.stats.replans < base.stats.replans ||
          stable(data.calls.slice(0, base.calls.length)) !== stable(base.calls) ||
          stable(data.tools.slice(0, base.tools.length)) !== stable(base.tools)) {
        throw new Error('Inconsistent execution budget');
      }
      for (const summary of data.summaries) {
        const attempt = data.attempts.find(a => a.key === summary.scope);
        if (!attempt || !summary.refs.every(ref => attempt.operations.some(o => o.key === ref) ||
          data.messages.some((m, i) => m.attempt === attempt.key && ref === attempt.key + '/message/' + i))) {
          throw new Error('Invalid summary provenance');
        }
      }
      restoreScheduler(data, allowed);
      for (const [i, a] of data.attempts.entries()) {
        if (a.key !== id + '/' + i || (a.status === 'running' && i !== data.attempts.length - 1)) throw new Error('Invalid attempt key');
        for (const [j, op] of a.operations.entries()) {
          if (op.key !== a.key + '/' + j || op.status === 'uncertain' ||
            (op.status === 'pending' && op.safety === 'manual') ||
            (op.status === 'confirmed' && !op.result)) throw new Error('Tool reconciliation required');
        }
      }
      session = new Session(this.repository, claim, data);
      const result = await execute(session);
      await session.finish(result);
      return result;
    } catch (error) {
      const status = !session || session.manual ? 'recovery_required' : 'interrupted';
      await detached(()=>this.repository.release(claim, status,error)).catch(() => {}); // A superseded owner cannot release a new lease.
      throw error;
    } finally {
      session?.close();
    }
  }
}

export class Session {
  readonly lost = new AbortController();
  private readonly heartbeat: ReturnType<typeof setInterval>;
  manual = false;
  constructor(private repo: RunRepository, private claim: Claim, readonly data: Snapshot) {
    this.heartbeat = setInterval(() => {
      void repo.renew(claim.id, claim.owner).then(ok => { if (!ok) this.lost.abort(); }, () => this.lost.abort());
    }, leaseMs / 3);
  }
  close() { clearInterval(this.heartbeat); }
  reconcile(): never {
    this.manual = true;
    throw new Error('Manual tool reconciliation required');
  }
  assertOwned() {
    if (this.manual) this.reconcile();
    if (this.lost.signal.aborted) throw this.lost.signal.reason ?? stale();
  }
  async save(checkpoint = false, status: RunStatus = 'running') {
    this.assertOwned();
    try {
      if(hasSecret(this.data))throw Error('Sensitive checkpoint rejected');
      await this.repo.save(this.claim, Snapshot.parse(this.data), status, checkpoint);
      this.claim.version++;
    } catch (error) {
      this.lost.abort(error);
      throw error;
    }
  }
  async beforeDispatch() {
    this.assertOwned();
    const valid = await this.repo.renew(this.claim.id, this.claim.owner).catch(() => false);
    if (!valid) {
      this.lost.abort(stale());
      this.assertOwned();
    }
  }
  async finish(result: ObjectiveResult) {
    for (const attempt of this.data.attempts) {
      if (attempt.status === 'running') attempt.status = 'interrupted';
    }
    this.data.final = result;
    const exhausted = /^(max_|deadline_exceeded)/.test(result.terminationReason);
    const status = exhausted ? 'budget_exhausted' : result.status === 'partial' ? 'partially_completed' : result.status;
    await this.save(true, status);
  }
}
