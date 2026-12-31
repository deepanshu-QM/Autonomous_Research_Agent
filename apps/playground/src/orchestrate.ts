import { classify,Reliability, reliabilityConfig } from '@research/reliability';
import { contextConfig, AgentOrchestrator } from '@research/agent-core';
import { LLMGateway, OllamaProvider, loadConfig } from '@research/llm';
import { ToolDispatcher, ToolRegistry, calculator, currentDateTime, textAnalyzer } from '@research/tools';

import { scenario } from './scenario.ts';

const args = process.argv.slice(2);
const demo = args[0] === '--scenario' ? args[1] ?? '' : undefined;
if (demo !== undefined && !['success', 'retry', 'replan', 'partial', 'budget'].includes(demo)) {
  throw new Error('Choose success, retry, replan, partial or budget');
}
const objective = demo ? 'Add 2 and 3, then double the result.' : args.join(' ').trim();
if (!objective) throw new Error('Usage: pnpm orchestrate "objective"');
const config = demo ? undefined : loadConfig(process.env);
const registry = new ToolRegistry();
registry.register(calculator);
registry.register(textAnalyzer);
registry.register(currentDateTime);
const context = contextConfig(process.env);
const agent = new AgentOrchestrator({
    context: { config: context },
  gateway: new LLMGateway(config ? new OllamaProvider({ ...config, maxOutputTokens: context.profile.maxGenerationTokens, contextWindow: context.profile.contextWindow }) : scenario(demo!), config?.timeoutMs ?? 10000),
  dispatcher: new ToolDispatcher(registry),
  permissions: new Set(['calculator:execute', 'text:analyze', 'clock:read']),
  config: demo === 'budget' ? { maxLLMCalls: 4 } : demo === 'partial'
    ? { attemptsPerTask: 1, maxRevisions: 0 } : demo === 'replan' ? { attemptsPerTask: 1 } : {},
  onEvent: ({type,taskId,elapsedMs}) => console.log(JSON.stringify({type,taskId,elapsedMs})),
});
const reliability=new Reliability(reliabilityConfig(process.env));
const controller = new AbortController();
const cancel = () => controller.abort();
process.once('SIGINT', cancel);
try {
  const result = await reliability.run(signal=>agent.run(objective,signal),controller.signal);
  console.log(JSON.stringify({ model: config?.model ?? 'scripted', status: result.status,
    reason: result.terminationReason, answer: result.answer, metrics: result.metrics }, null, 2));
  if (result.status !== 'completed') process.exitCode = result.status === 'cancelled' ? 130 : 1;
}catch(error){
  const category=classify(error).category;
  console.error({category});
  process.exitCode=category==='cancelled'?130:1;
} finally {
  process.off('SIGINT', cancel);
  await reliability.shutdown();
}
