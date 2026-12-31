import { ReliabilityConfig } from './schemas.ts';
export function reliabilityConfig(env: NodeJS.ProcessEnv) {
  return ReliabilityConfig.parse({
    logging: env.AGENT_LOG_LEVEL ?? 'silent',
    tracing: env.AGENT_TRACING ?? 'off',
    ...(env.AGENT_OTLP_URL ? { otlp: env.AGENT_OTLP_URL } : {}),
    retry: { attempts: Number(env.AGENT_MAX_ATTEMPTS ?? 3) },
    limits: { inference: { concurrency: Number(env.AGENT_INFERENCE_CONCURRENCY ?? 1) } },
    timeouts: {
      shutdown: Number(env.AGENT_SHUTDOWN_MS ?? 10000),
      inference: Number(env.LLM_TIMEOUT_MS ?? 180000),
    },
  });
}
