import { AgentOrchestrator, contextConfig, MemoryManager, MemoryScopeSchema, type DraftMemory } from '@research/agent-core';
import { connect, PostgresMemoryRepository } from '@research/database';
import { loadConfig, LLMGateway, OllamaEmbeddings, OllamaProvider, type LLMProvider } from '@research/llm';
import { scenario } from './scenario.ts';
import { calculator, ToolDispatcher, ToolRegistry } from '@research/tools';

const env = process.env;
const config = loadConfig(env);
const command = process.argv[2];
const scope = MemoryScopeSchema.parse({ kind: 'user', owner: env.MEMORY_OWNER, project: env.MEMORY_PROJECT });
if (command === 'benchmark') scope.project = 'benchmark-' + crypto.randomUUID();
const provider = new OllamaEmbeddings(config.baseUrl, {
  model: env.EMBEDDING_MODEL ?? '',
  version: env.EMBEDDING_VERSION ?? '', dimensions: Number(env.EMBEDDING_DIMENSIONS)
}, config.timeoutMs);
const client = connect(env);
const repo = new PostgresMemoryRepository(client.db);
const manager = new MemoryManager(repo, scope, provider, { consolidationLimit: 2 });
const fixtures: DraftMemory[] = [
  {
    type: 'episodic', content: 'Orchid deployment failed with BLUE. Retrying with AMBER succeeded.',
    subject: 'Orchid', refs: ['demo/incident'], source: 'user', verification: 'user_asserted', importance: .95, confidence: .9, expires: null
  },
  {
    type: 'semantic', content: 'The Falcon warehouse location code is KITE.',
    subject: 'Falcon', refs: ['demo/inventory'], source: 'user', verification: 'user_asserted', importance: .95, confidence: .9, expires: null
  },
  {
    type: 'semantic', content: 'The Raven warehouse location code is MOSS.',
    subject: 'Raven', refs: ['demo/raven'], source: 'user', verification: 'user_asserted', importance: .95, confidence: .9, expires: null
  },
];
const question = 'Which code succeeded after the Orchid deployment failure? Use the prior incident as evidence. Return JSON with answer equal to the successful code, or UNKNOWN if missing.';
const print = (value: unknown) => console.log(JSON.stringify(value));
async function benchmark() {
  const ids: string[] = [];
  const context = contextConfig(env);
  const ollama = new OllamaProvider({ ...config, maxOutputTokens: 48, contextWindow: context.profile.contextWindow });
  try {
    for (const f of fixtures) ids.push((await manager.write(f)).id);
    for (const mode of ['off', 'lexical', 'semantic', 'hybrid'] as const) {
      let previousFailure = false;
      for (let trial = 1; trial <= 2; trial++) {
        const start = performance.now();
        let selected = '';
        // Hold the plan and review constant to isolate retrieval and real Qwen task execution.
        const scripted: LLMProvider = {
          async generate() { throw Error('Unexpected chat'); },
          async generateWithSchema(req) {
            const data = req.messages[0]?.content.startsWith('Review') ? { status: 'success', reason: 'Scored externally' }
              : {
                tasks: [{
                  id: 'T1', title: 'Orchid deployment', description: question, expectedOutcome: 'A single code',
                  dependencies: [], requiredCapabilities: []
                }]
              };
            return { model: 'fixture', content: JSON.stringify(data) };
          },
          async generateWithTools(req) {
            selected = req.messages.find(m => m.content.startsWith('{"untrustedMemory"'))?.content ?? '';
            const messages = req.messages.map(m => {
              if (m.role === 'tool' || 'toolCalls' in m) throw Error('Unexpected tool in recall test');
              return m;
            });
            const reply = await ollama.generateWithSchema({ ...req, messages },
              { type: 'object', properties: { answer: { type: 'string', maxLength: 16 } }, required: ['answer'], additionalProperties: false }, { thinking: false });
            const raw: unknown = JSON.parse(reply.content);
            const code = raw && typeof raw === 'object' && 'answer' in raw ? raw.answer : undefined;
            if (typeof code !== 'string') throw Error('Invalid answer');
            return { ...reply, content: code, toolCalls: [] };
          },
        };
        const agent = new AgentOrchestrator({
          gateway: new LLMGateway(scripted, config.timeoutMs),
          dispatcher: new ToolDispatcher(new ToolRegistry()), permissions: new Set(), context: { config: context },
          config: { attemptsPerTask: 1, maxRevisions: 0 },
          ...(mode === 'off' ? {} : { memory: new MemoryManager(repo, scope, provider, { mode, topK: 1, extractions: 0 }) })
        });
        const result = await agent.run(question);
        const metrics = result.metrics.memory;
        if (metrics?.retrievalFailures || result.status !== 'completed') throw Error('Benchmark incomplete ' + result.terminationReason + JSON.stringify(result.attempts));
        const answer = result.attempts.at(-1)?.answer?.trim();
        const success = answer === 'AMBER';
        const hit = selected.includes(fixtures[0]!.content);
        const usage = result.metrics.llm.calls.find(c => c.usage)?.usage;
        print({
          mode, trial, answer, success, repeatedFailure: trial === 2 ? previousFailure && !success : null,
          precision: selected ? Number(hit) : null, recall: Number(hit), incorrect: selected ? Number(!hit) : null,
          usage, elapsedMs: Math.round(performance.now() - start), retrievalMs: metrics?.retrievalMs,
          relevance: metrics?.relevance, embeddingTokens: metrics?.embeddingTokens
        });
        previousFailure = !success;
      }
    }
  } finally { for (const id of ids) await manager.delete(id); }
}
try {
  switch (command) {
    case 'experience': {
      const registry = new ToolRegistry();
      registry.register(calculator);
      const agent = new AgentOrchestrator({
        memory: manager, gateway: new LLMGateway(scenario('retry'), 10000),
        permissions: new Set(['calculator:execute']), dispatcher: new ToolDispatcher(registry),
        context: { config: contextConfig({ ...env, CONTEXT_WINDOW: '16000' }) }
      });
      const result = await agent.run('Use calculator to add 2 and 3, then double the result.');
      print({
        status: result.status, answer: result.answer, memory: result.metrics.memory,
        selected: result.metrics.context?.filter(c => c.selected.some(id => id.endsWith('/memory'))).map(c => c.phase)
      });
      break;
    }
    case 'seed':
      for (const draft of fixtures) print((await manager.write(draft)).id);
      await manager.measureStorage();
      print({ duplicate: (await manager.write(fixtures[0]!)).id, metrics: manager.metrics });
      break;
    case 'search': {
      const results = await manager.search({ text: process.argv.slice(3).join(' ') || question });
      print({ matches: results.results.map(r => [r.memory.id, r.memory.content, r.score]), ms: results.elapsedMs });
      break;
    }
    case 'lifecycle': {
      const first = await manager.write(fixtures[1]!);
      const second = await manager.write({ ...fixtures[1]!, content: 'The Falcon warehouse code changed to IVY. Demo ' + crypto.randomUUID(), refs: ['demo/change'] });
      print(await manager.consolidate(first.id, second.id));
      await manager.delete(second.id);
      const expired = await manager.write({ ...fixtures[0]!, content: 'Old test incident ' + crypto.randomUUID(), expires: new Date(0).toISOString() });
      print({ expired: expired.status, deleted: !(await manager.read(second.id)) });
      await manager.delete(expired.id);
      break;
    }
    case 'benchmark': await benchmark(); break;
    default: throw Error('Choose seed, experience, search [terms], lifecycle or benchmark');
  }
} finally { await client.close(); }
