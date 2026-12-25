import { z } from 'zod';

const environment = z.object({
  OLLAMA_BASE_URL: z.string().trim().refine(value => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol)
      && !url.username && !url.password && !url.search && !url.hash;
  }, 'Expected an HTTP(S) base URL without credentials, query or fragment'),
  OLLAMA_MODEL: z.string().trim().min(1),
  LLM_TIMEOUT_MS: z.string().regex(/^\d+$/).transform(Number)
    .pipe(z.number().int().positive().max(2_147_483_647)),
});

export function loadConfig(env: NodeJS.ProcessEnv) {
  const parsed = environment.safeParse(env);
  if (!parsed.success) {
    const keys = parsed.error.issues.map(issue => issue.path.join('.'));
    throw new Error(`Missing or invalid configuration: ${keys.join(', ')}`);
  }
  return {
    baseUrl: parsed.data.OLLAMA_BASE_URL.replace(/\/+$/, ''),
    model: parsed.data.OLLAMA_MODEL,
    timeoutMs: parsed.data.LLM_TIMEOUT_MS,
  };
}
