import type { Snapshot, RunStatus } from './state.ts';

export interface RunHeader {
  id: string;
  version: number;
  status: RunStatus;
  objective: string;
}
export interface StoredRun extends RunHeader { head: unknown }
export interface Claim { id: string; owner: string; version: number }
export interface RunRepository {
  create(data: Snapshot): Promise<void>;
  read(id: string): Promise<StoredRun>;
  list(): Promise<RunHeader[]>;
  checkpoints(id: string): Promise<{ seq: number; payload: unknown }[]>;
  claim(id: string, owner: string): Promise<StoredRun>;
  renew(id: string, owner: string): Promise<boolean>;
  save(claim: Claim, data: Snapshot, status: RunStatus, checkpoint: boolean): Promise<void>;
  release(claim: Claim, status: 'interrupted' | 'recovery_required' | 'cancelled', cause?:unknown): Promise<void>;
}

export const leaseMs = 120000;
export const stale = () => new Error('Objective busy, terminal or stale ownership');
