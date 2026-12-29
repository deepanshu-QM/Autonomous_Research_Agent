import type { z } from 'zod';
import { LLMError, LLMGateway, loadConfig, OllamaProvider } from '../src/index.ts';

export async function runExample<S extends z.ZodType>(schema: S, prompt: string) {
  const start = performance.now();
  try {
    const config = loadConfig(process.env);
    const gateway = new LLMGateway(new OllamaProvider(config), config.timeoutMs);
    const result = await gateway.generateStructured({
      messages: [{ role: 'user', content: prompt }],
    }, schema);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    if (error instanceof LLMError) console.error(error.code, error.message, error.stats);
    else console.error(error instanceof Error ? error.message : 'Generation failed');
    process.exitCode = 1;
  } finally {
    console.log('Elapsed milliseconds:', Math.round(performance.now() - start));
  }
}
