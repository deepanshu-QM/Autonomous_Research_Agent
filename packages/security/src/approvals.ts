import { isDeepStrictEqual } from 'node:util';
import { ApprovalRequest, ApprovalDecision, Binding, SecurityPrincipal } from './schemas.ts';
import { hasSecret } from './guardrails.ts';

export class ApprovalPending extends Error {
  constructor(readonly id: string) {
    super('Awaiting approval');
  }
}
export interface ApprovalStore {
  list(runId: string): Promise<ApprovalRequest[]>;
  insert(request: ApprovalRequest): Promise<ApprovalRequest>;
  find(id: string): Promise<ApprovalRequest | undefined>;
  transition(before: ApprovalRequest, after: ApprovalRequest): Promise<boolean>;
}
export class MemoryApprovals implements ApprovalStore {
  private rows = new Map<string, ApprovalRequest>();
  async list(runId: string) {
    return structuredClone([...this.rows.values()].filter((r) => r.runId === runId));
  }
  async insert(row: ApprovalRequest) {
    const old = [...this.rows.values()].find((x) => x.runId === row.runId && x.key === row.key);
    if (!old) this.rows.set(row.id, structuredClone(row));
    return structuredClone(old ?? row);
  }
  async find(id: string) {
    return structuredClone(this.rows.get(id));
  }
  async transition(before: ApprovalRequest, after: ApprovalRequest) {
    if (!isDeepStrictEqual(this.rows.get(before.id), before)) return false;
    this.rows.set(before.id, structuredClone(after));
    return true;
  }
}
export class ApprovalManager {
  constructor(
    private store: ApprovalStore,
    private ttl = 300000,
    private now = Date.now,
  ) {
    if (!Number.isSafeInteger(ttl) || ttl <= 0 || ttl > 86400000) throw Error('Invalid approval lifetime');
  }
  private async live(row: ApprovalRequest) {
    if (['pending', 'approved'].includes(row.status) && this.now() >= row.expires) {
      await this.store.transition(row, { ...row, status: 'expired' });
      return false;
    }
    return true;
  }
  async cancelRun(runId: string) {
    for (const request of await this.store.list(runId)) {
      const row = await this.inspect(request.id);
      if (
        (row.status === 'pending' || row.status === 'approved') &&
        !(await this.store.transition(row, { ...row, status: 'cancelled' }))
      )
        throw Error('Concurrent approval change');
    }
  }
  async inspect(id: string) {
    const row = ApprovalRequest.parse(await this.store.find(id));
    return (await this.live(row)) ? row : ApprovalRequest.parse(await this.store.find(id));
  }
  async decide(input: ApprovalDecision, actor: SecurityPrincipal) {
    const { id, action } = ApprovalDecision.parse(input);
    const user = SecurityPrincipal.parse(actor);
    const row = await this.inspect(id);
    if (
      user.workspace !== row.principal.workspace ||
      !user.roles.includes('approver') ||
      user.id === row.principal.id
    )
      return false;
    if (row.status !== 'pending' && !(row.status === 'approved' && action === 'cancelled')) return false;
    return this.store.transition(row, { ...row, status: action, reviewer: user.id });
  }
  async authorize(input: Binding) {
    const binding = Binding.parse(input);
    if (hasSecret(binding)) return false;
    const created = this.now();
    const row = ApprovalRequest.parse(
      await this.store.insert({
        ...binding,
        id: crypto.randomUUID(),
        created,
        expires: created + this.ttl,
        status: 'pending',
      }),
    );
    const { id, status, reviewer, created: _, expires: __, ...bound } = row;
    if (!(await this.live(row))) return false;
    if (!isDeepStrictEqual(bound, binding)) {
      if (status === 'pending' || status === 'approved')
        await this.store.transition(row, { ...row, status: 'cancelled' });
      return false;
    }
    if (status === 'pending') throw new ApprovalPending(id);
    if (status !== 'approved' || !reviewer || reviewer === row.principal.id) return false;
    return this.store.transition(row, { ...row, status: 'consumed' });
  }
}
