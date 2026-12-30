import { contextConfig, runToolRound } from '@research/agent-core';
import { LLMGateway, OllamaProvider, loadConfig } from '@research/llm';
import { MetricsCollector } from '@research/metrics';
import { ToolDispatcher, ToolRegistry, calculator, currentDateTime, textAnalyzer } from '@research/tools';

const context = contextConfig(process.env);
const controller = new AbortController();
const cancel = () => controller.abort();
process.once('SIGINT', cancel);
const metrics = new MetricsCollector();
try {
  const config = loadConfig(process.env);
  const registry = new ToolRegistry();
  registry.register(calculator);
  registry.register(currentDateTime);
  registry.register(textAnalyzer);
  const permissions = new Set(['calculator:execute', 'clock:read', 'text:analyze']);
  const objective = process.argv.slice(2).join(' ').trim();
  if (!objective) throw new Error('Usage: pnpm playground "What is 847 times 293?"');
  console.log('Model:', config.model, 'Tools:', registry.describeAvailable(permissions).map(t => t.name));
  const result = await runToolRound({
    context: { config: context },
    objective, permissions, metrics, signal: controller.signal,
    gateway: new LLMGateway(new OllamaProvider({ ...config, maxOutputTokens: context.profile.maxGenerationTokens, contextWindow: context.profile.contextWindow }), config.timeoutMs),
    dispatcher: new ToolDispatcher(registry),
  });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Round failed');
  console.error(JSON.stringify(metrics.snapshot()));
  process.exitCode = 1;
} finally {
  process.off('SIGINT', cancel);
}
