import { loadConfig, LLMError, LLMGateway, OllamaProvider } from '../src/index.ts';

try {
  const config = loadConfig(process.env);
  const gateway = new LLMGateway(new OllamaProvider(config), config.timeoutMs);
  const question = process.argv.slice(2).join(' ') || 'Explain autonomous AI agents in simple terms.';
  const response = await gateway.generate({ messages: [{ role: 'user', content: question }] });
  console.log('Model:', response.model);
  console.log('Question:', question);
  console.log('Response:', response.content);
  if (response.usage) console.log('Token usage:', response.usage);
} catch (error) {
  if (error instanceof LLMError) console.error(error.code, error.message);
  else console.error(error instanceof Error ? error.message : 'Generation failed');
  process.exitCode = 1;
}
