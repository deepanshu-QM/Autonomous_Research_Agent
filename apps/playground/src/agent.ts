import { classify,Reliability, reliabilityConfig } from '@research/reliability';
import { contextConfig, Agent } from '@research/agent-core';
import { LLMGateway, OllamaProvider, loadConfig } from '@research/llm';
import { ToolDispatcher, ToolRegistry, calculator, currentDateTime, textAnalyzer } from '@research/tools';

const context = contextConfig(process.env);
const reliability=new Reliability(reliabilityConfig(process.env));
const controller = new AbortController();
const cancel = () => controller.abort();
process.once('SIGINT', cancel);
try {
  const objective = process.argv.slice(2).join(' ').trim();
  if (!objective) throw new Error('Usage: pnpm agent "Multiply 25 by 8, then subtract 35."');
  const config = loadConfig(process.env);
  const registry = new ToolRegistry();
  registry.register(calculator);
  registry.register(currentDateTime);
  registry.register(textAnalyzer);
  const agent = new Agent({
    context: { config: context },
    gateway: new LLMGateway(new OllamaProvider({ ...config, maxOutputTokens: context.profile.maxGenerationTokens, contextWindow: context.profile.contextWindow }), config.timeoutMs),
    dispatcher: new ToolDispatcher(registry),
    permissions: new Set(['calculator:execute', 'clock:read', 'text:analyze']),
    onEvent(event) {
      console.log(JSON.stringify({type:event.type,runId:event.runId,iteration:event.iteration,elapsedMs:event.elapsedMs}));
    },
  });
  console.log(JSON.stringify({ model: config.model, budget: agent.budget }));
  const { run, answer, metrics, inferenceError } = await reliability.run(signal=>agent.run(objective,signal),controller.signal);
  console.log(JSON.stringify({ status: run.status, answer, inferenceError, metrics }, null, 2));
  if (run.status !== 'completed') process.exitCode = run.status === 'cancelled' ? 130 : 1;
} catch (error) {
  const category=classify(error).category;
  console.error({category});
  process.exitCode=category==='cancelled'?130:1;
} finally {
  process.off('SIGINT', cancel);
  await reliability.shutdown();
}
