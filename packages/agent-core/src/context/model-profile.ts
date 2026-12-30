import { ContextConfigSchema } from './schemas.ts';

export function contextConfig(env: NodeJS.ProcessEnv = {}) {
  const max = Number(env.CONTEXT_MAX_GENERATION ?? 512);
  return ContextConfigSchema.parse({
    profile: { model: env.OLLAMA_MODEL ?? 'generic', contextWindow: Number(env.CONTEXT_WINDOW ?? 4096),
      maxGenerationTokens: max, reservedOutputTokens: Number(env.CONTEXT_RESERVED_OUTPUT ?? max),
      safetyMargin: Number(env.CONTEXT_MARGIN ?? 256) },
    summary: env.CONTEXT_SUMMARY ?? 'off',
  });
}
