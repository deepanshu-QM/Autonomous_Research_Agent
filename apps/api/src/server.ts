import {JobProducer,WorkerConfiguration} from '@research/queue';
import { buildApp } from './app.ts';
import { connect } from '@research/database';
import { health, ollamaProbe, Reliability, reliabilityConfig, type Probe } from '@research/reliability';

const env = process.env;
const runtime = new Reliability(reliabilityConfig(env));
const database = env.POSTGRES_DB ? connect(env) : undefined;
const probes: Probe[] = [
  {
    name: 'postgres',
    required: true,
    domain: 'database',
    async check() {
      if (!database) throw Error('Database not configured');
      await database.health();
    },
  },
  ollamaProbe(env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434', env.OLLAMA_MODEL ?? 'qwen3:4b'),
];
if (env.EMBEDDING_VERSION && env.EMBEDDING_MODEL && env.OLLAMA_BASE_URL)
  probes.push(ollamaProbe(env.OLLAMA_BASE_URL, env.EMBEDDING_MODEL, env.EMBEDDING_VERSION));
const enabled=!!(env.QUEUE_USER_TOKEN||env.QUEUE_REVIEWER_TOKEN);
if(enabled&&!database)throw Error('Queue API requires PostgreSQL');
const app=buildApp(()=>health(runtime,probes),enabled&&database?{
  producer:new JobProducer(database.db,WorkerConfiguration.parse(env)),runtime,
  userToken:env.QUEUE_USER_TOKEN??'',reviewerToken:env.QUEUE_REVIEWER_TOKEN??''
}:undefined);
const stop = async () => {
  await runtime.shutdown(async () => {
    await app.close();
    await database?.close();
  });
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
try {
  const address = await app.listen({ host: '127.0.0.1', port: 3000 });
  console.log('Listening at ' + address);
} catch {
  console.error('Health service startup failed');
  await stop();
  process.exitCode = 1;
}
