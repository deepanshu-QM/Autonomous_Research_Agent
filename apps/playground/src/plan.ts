import { contextConfig, Planner, TaskScheduler } from '@research/agent-core';
import { LLMGateway, OllamaProvider, loadConfig } from '@research/llm';
import { ToolRegistry, calculator, currentDateTime, textAnalyzer } from '@research/tools';

const context = contextConfig(process.env);
const controller = new AbortController();
const cancel = () => controller.abort();
process.once('SIGINT', cancel);
try {
  const objective = process.argv.slice(2).join(' ').trim();
  if (!objective) throw new Error('Usage: pnpm plan "Describe your objective"');
  const config = loadConfig(process.env);
  const registry = new ToolRegistry();
  registry.register(calculator);
  registry.register(textAnalyzer);
  registry.register(currentDateTime);
  const permissions = new Set(['calculator:execute', 'clock:read', 'text:analyze']);
  const planner = new Planner({
    context: { config: context },
    gateway: new LLMGateway(new OllamaProvider({ ...config, maxOutputTokens: context.profile.maxGenerationTokens, contextWindow: context.profile.contextWindow }), config.timeoutMs), registry, permissions,
  });
  console.log(JSON.stringify({ model: config.model, limits: planner.config }));
  const result = await planner.plan({ objective, signal: controller.signal });
  console.log(JSON.stringify(result, null, 2));
  if (!result.success) {
    process.exitCode = result.error.code === 'CANCELLED' ? 130 : 1;
  } else {
    const allowed = new Set(registry.describeAvailable(permissions).map(tool => tool.name));
    const makeScheduler = () => new TaskScheduler(result.plan, allowed, planner.config);
    console.log('Graph (prerequisites -> task)');
    for (const task of result.plan.tasks) {
      console.log(`${task.dependencies.join(', ') || '[root]'} -> ${task.id} ${JSON.stringify(task.title)}`);
    }
    console.log('Valid order:', result.executionOrder.join(' -> '));
    const success = makeScheduler();
    const show = (scheduler: TaskScheduler) => console.log(
      scheduler.snapshot().map(s => `${s.taskId}=${s.status}`).join(' '));
    console.log('Simulated completion (no tools executed)');
    show(success);
    for (const id of success.getExecutionOrder()) {
      success.startTask(id);
      success.completeTask(id, { simulated: true });
      show(success);
    }
    const failure = makeScheduler();
    const roots = failure.getReadyTasks();
    const root = roots.find(t => result.plan.tasks.some(child => child.dependencies.includes(t.id))) ?? roots[0]!;
    console.log('Simulated failure of', root.id);
    failure.startTask(root.id);
    failure.failTask(root.id, 'Simulated failure');
    show(failure);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Planning failed');
  process.exitCode = 1;
} finally {
  process.off('SIGINT', cancel);
}
