import { leaseMs, stale, type RunRepository, type StoredRun, type Claim } from './repository.ts';
import type { Snapshot, RunStatus } from './state.ts';

export class MemoryRepository implements RunRepository {
  private rows = new Map<string, StoredRun & { owner: string; until: number }>();
  private history = new Map<string, { seq: number; payload: unknown }[]>();
  constructor(private now = Date.now) {}
  private row(id: string) {
    const row = this.rows.get(id);
    if (!row) throw new Error('Unknown objective');
    return row;
  }
  async create(data: Snapshot) {
    const { id, objective } = data.run;
    if (this.rows.has(id)) throw stale();
    this.rows.set(id, { id, objective, head: structuredClone(data), owner: '', version: 0, until: 0, status: 'pending' });
    this.history.set(id, [{ seq: 0, payload: structuredClone(data) }]);
  }
  async read(id: string) {
    const { owner, until, ...run } = this.row(id);
    if (owner && until <= this.now()) run.status = 'interrupted';
    return structuredClone(run);
  }
  async list() {
    return Promise.all([...this.rows.keys()].map(async id => {
      const { head, ...header } = await this.read(id);
      return header;
    }));
  }
  async checkpoints(id: string) { return structuredClone(this.history.get(id) ?? []); }
  async claim(id: string, owner: string) {
    const row = this.row(id);
    if (!['pending', 'interrupted', 'running'].includes(row.status) || row.until > this.now()) throw stale();
    Object.assign(row, { owner, status: 'running', until: this.now() + leaseMs });
    return this.read(id);
  }
  async renew(id: string, owner: string) {
    const row = this.row(id);
    if (row.owner !== owner || row.until <= this.now()) return false;
    row.until = this.now() + leaseMs;
    return true;
  }
  private locked(c: Claim) {
    const row = this.row(c.id);
    if (row.version !== c.version || row.owner !== c.owner || row.until <= this.now()) throw stale();
    return row;
  }
  async save(c: Claim, data: Snapshot, status: RunStatus, checkpoint: boolean) {
    const row = this.locked(c);
    row.head = structuredClone(data);
    row.status = status;
    row.version++;
    if (checkpoint) this.history.get(c.id)!.unshift({ seq: row.version, payload: structuredClone(data) });
    if (status !== 'running') Object.assign(row, { owner: '', until: 0 });
  }
  async release(c: Claim, status: 'interrupted' | 'recovery_required' | 'cancelled') {
    Object.assign(this.locked(c), { status, owner: '', until: 0, version: c.version + 1 });
  }
}
