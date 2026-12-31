import { z } from 'zod';
import {
  ApprovalManager,
  ApprovalPending,
  PolicyEngine,
  withSecurity,
  type SecuritySession,
} from '@research/security';
import { AgentOrchestrator, CheckpointManager } from '@research/agent-core';
import { connect, PostgresRepository, SecurityRepository } from '@research/database';
import { LLMGateway } from '@research/llm';
import { calculator, ToolDispatcher, ToolRegistry } from '@research/tools';
import { scenario } from './scenario.ts';

const [command, arg] = process.argv.slice(2);
const db = connect(process.env);
const store = new SecurityRepository(db.db);
const manager = new ApprovalManager(store, command === 'short' ? 1500 : 300000);
const checkpoints = new CheckpointManager(new PostgresRepository(db.db));
const principal = { id: 'developer', workspace: 'local', roles: ['researcher'] };
const reviewer = { id: 'reviewer', workspace: 'local', roles: ['approver'] };
const policy = new PolicyEngine({
  version: 1,
  rules: [
    { tool: 'calculator', operation: 'add', effect: 'require_approval' },
    { tool: 'calculator', operation: 'multiply', effect: 'allow' },
  ],
});
function scope(runId: string): SecuritySession {
  return {
    context: {
      runId,
      principal,
      resource: { owner: principal.id, workspace: 'local', target: 'demo' },
      remaining: 10,
      capabilities: ['calculator:execute'],
    },
    policy,
    approvals: manager,
    audit: (r) => store.append(r),
  };
}
async function main() {
  if (process.env.NODE_ENV === 'production') throw Error('Development only');
  const start = command === 'start' || command === 'short';
  const id = start
    ? await withSecurity(scope(crypto.randomUUID()), () =>
        checkpoints.create('Add 2 and 3, then double the result.'),
      )
    : z.uuid().parse(arg);
  if (command === 'inspect') return manager.inspect(id);
  if (command === 'list') return Promise.all((await store.list(id)).map((r) => manager.inspect(r.id)));
  if (command === 'audit') return store.history(id);
  if (command === 'approve' || command === 'reject' || command === 'cancel') {
    const action = command === 'approve' ? 'approved' : command === 'reject' ? 'rejected' : 'cancelled';
    const ok = await manager.decide({ id, action }, reviewer);
    if (ok && action !== 'approved') {
      const runId = (await manager.inspect(id)).runId;
      await withSecurity(scope(runId), () => checkpoints.cancel(runId));
    }
    return { ok, status: (await manager.inspect(id)).status };
  }
  if (!start && command !== 'resume') throw Error('Unknown command');
  if (!start) {
    const rows = await store.list(id);
    if (
      !rows.length ||
      !(await Promise.all(rows.map((r) => manager.inspect(r.id)))).every(
        (r) => r.status === 'approved' || r.status === 'consumed',
      )
    )
      throw Error('No live approval');
  }
  const registry = new ToolRegistry();
  registry.register(calculator);
  const agent = new AgentOrchestrator({
    gateway: new LLMGateway(scenario('success'), 10000),
    dispatcher: new ToolDispatcher(registry),
    permissions: new Set(['calculator:execute']),
  });
  try {
    const result = await withSecurity(scope(id), () => agent.resume(checkpoints, id));
    return { runId: id, status: result.status, answer: result.answer };
  } catch (e) {
    if (e instanceof ApprovalPending) return { runId: id, status: 'awaiting_approval', approvalId: e.id };
    throw e;
  }
}
try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (e) {
  console.error('Approval workflow stopped', e instanceof Error ? e.name : 'error');
  process.exitCode = 1;
} finally {
  await db.close();
}
