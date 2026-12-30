import { contextConfig, AgentOrchestrator, CheckpointManager, Snapshot } from '@research/agent-core';
import { connect, PostgresRepository } from '@research/database';
import { LLMGateway, OllamaProvider, loadConfig } from '@research/llm';
import { ToolDispatcher, ToolRegistry, calculator, currentDateTime, textAnalyzer } from '@research/tools';
import { scenario } from './scenario.ts';

const [command, ...args] = process.argv.slice(2);
const db = connect(process.env);
const repo = new PostgresRepository(db.db);
const manager = new CheckpointManager(repo);
const controller = new AbortController();
const stop = () => controller.abort();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
const example = '[scripted-demo] Add 2 and 3, then double the result.';

async function main() {
  if (command === 'migrate') { await db.migrate(); return 'Migrations applied'; }
  if (command === 'health') { await db.health(); return 'PostgreSQL ready'; }
  if (command === 'list') return repo.list();
  const id = args[0];
  if (command === 'inspect' && id) return repo.read(id);
  if (command === 'cancel' && id) { await manager.cancel(id); return 'Cancelled'; }
  if (command === 'create') return manager.create(args.join(' '));
  const demo = command === 'demo' || command === 'demo-crash' || command === 'resume-demo';
  const resume = command === 'resume' || command === 'resume-demo';
  if ((!demo && !resume && command !== 'start') || (resume && !id)) {
    throw new Error('Expected health, migrate, list, create/start <objective>, inspect/resume/cancel <id>, demo, demo-crash or resume-demo <id>');
  }
  const config = demo ? undefined : loadConfig(process.env);
  const runId = resume ? id! : await manager.create(demo ? example : args.join(' '));
  if (resume && demo && Snapshot.parse((await repo.read(runId)).head).run.objective !== example) {
    throw new Error('Scripted provider restricted to the example objective');
  }
  console.log('Run ID', runId);
  const registry = new ToolRegistry();
  registry.register(calculator);
  registry.register(currentDateTime);
  registry.register(textAnalyzer);
  const context = contextConfig(process.env);
  const agent = new AgentOrchestrator({
    context: { config: context },
    gateway: new LLMGateway(config ? new OllamaProvider({ ...config, maxOutputTokens: context.profile.maxGenerationTokens, contextWindow: context.profile.contextWindow })
      : scenario('success'), config?.timeoutMs ?? 10000),
    dispatcher: new ToolDispatcher(registry),
    permissions: new Set(['calculator:execute', 'text:analyze', 'clock:read']),
    onEvent(event) {
      console.log(JSON.stringify(event));
      // Explicit fault injection only for this new, scripted, side-effect-free objective.
      if (command === 'demo-crash' && event.type === 'task.scheduled' && event.taskId === 'T2') process.exit(86);
    },
  });
  const result = await agent.resume(manager, runId, controller.signal);
  if (result.status !== 'completed') process.exitCode = result.status === 'cancelled' ? 130 : 1;
  return { status: result.status, reason: result.terminationReason, answer: result.answer, metrics: result.metrics };
}

try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (error) {
  // Drizzle errors may embed query parameters, including the full run history.
  if (error instanceof Error && 'issues' in error && Array.isArray(error.issues)) {
    console.error(error.issues.map(issue => issue.path));
  }
  console.error(error instanceof Error ? error.message.split('\n')[0]?.slice(0, 140) : 'Database operation failed');
  process.exitCode = 1;
} finally {
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
  await db.close();
}
