import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { arch, cpus, platform, totalmem } from 'node:os';
import {Reliability,reliabilityConfig} from '@research/reliability';
import { parseArgs } from 'node:util';
import { CheckpointManager, MemoryManager } from '@research/agent-core';
import {
  connect,
  PostgresEvaluationRepository,
  PostgresMemoryRepository,
  PostgresRepository,
} from '@research/database';
import {
  DatasetManager,
  EvaluationConfig,
  EvaluationRunner,
  ExperimentManager,
  Judge,
  RegressionDetector,
  ReportGenerator,
  compare,
  presets,
  hash,
  EvaluationSuite,
} from '@research/evaluation';
import { loadConfig, LLMGateway, OllamaEmbeddings, OllamaProvider } from '@research/llm';

const {
  positionals: [command, arg, second],
  values: flags,
} = parseArgs({
  allowPositionals: true,
  options: {
    configs: { type: 'string' },
    suite: { type: 'string' },
    trials: { type: 'string' },
    judge: { type: 'boolean' },
    format: { type: 'string' },
    seed: { type: 'string' },
    temperature: { type: 'string' },
    output: { type: 'string' },
    timeout: { type: 'string' },
    tokens: { type: 'string' },
    dataset: { type: 'string' },
    success: { type: 'string' },
    latency: { type: 'string' },
    tools: { type: 'string' },
    cost: { type: 'string' },
    'token-growth': { type: 'string' },
  },
});
const env = process.env;
const dir = 'packages/evaluation/datasets/';
const data = await new DatasetManager().load(flags.dataset ?? dir + 'benchmark-v1.jsonl');
const suites = JSON.parse(await readFile(dir + 'suites.json', 'utf8')) as Record<string, string[]>;
const controller = new AbortController();
process.once('SIGINT', () => controller.abort());
const signal = controller.signal;
const print = (o: unknown) => console.log(JSON.stringify(o, null, 2));
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
async function metadata(base: string, model: string) {
  const files = git(
    'ls-files',
    '-co',
    '--exclude-standard',
    '--',
    'packages',
    'apps',
    'pnpm-lock.yaml',
    'package.json',
  )
    .split(/\r?\n/)
    .filter((f) => f.includes('/src/') || f.endsWith('package.json') || f === 'pnpm-lock.yaml')
    .sort();
  const source = hash(await Promise.all(files.map(async (f) => [f, hash(await readFile(f, 'utf8'))])));
  const response = await fetch(base + '/api/tags', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    redirect: 'error',
  });
  const tags = (await response.json()) as { models: { name: string; digest: string }[] };
  return {
    model,
    digest: tags.models.find((m) => m.name === model)?.digest ?? null,
    embedding: env.EMBEDDING_VERSION ?? null,
    commit: git('rev-parse', 'HEAD'),
    dirty: !!git('status', '--porcelain'),
    source,
    prompts: 'evaluation-v1',
    clock: '2026-01-01T00:00:00.000Z',
    runtime: process.versions.bun ?? process.version,
    os: platform(),
    arch: arch(),
    cpu: cpus()[0]?.model ?? null,
    ram: totalmem(),
    fixturePolicy: 'fresh project per trial, explicit incident fixtures only',
  };
}
async function main() {
  if (command === 'datasets') {
    print({ dataset: data.id, version: data.version, hash: hash(data), tasks: data.tasks.length, suites });
    return;
  }
  if (
    !command ||
    !['task', 'suite', 'experiment', 'compare', 'regress', 'failures', 'export', 'pair'].includes(command)
  )
    throw Error('Use datasets, task, suite, experiment, compare, regress, failures, export or pair');
  const client = connect(env);
  const reliability=new Reliability(reliabilityConfig(env));
  const repo = new PostgresEvaluationRepository(client.db);
  try {
    if (['compare', 'regress', 'failures', 'export', 'pair'].includes(command)) {
      if (!arg) throw Error('Missing experiment UUID');
      const a = await repo.load(arg);
      if (command === 'failures') {
        print(a.results.filter((r) => !r.passed));
        return;
      }
      if (command === 'export') {
        const format = flags.format ?? 'json';
        if (format !== 'csv' && format !== 'markdown' && format !== 'json')
          throw Error('Expected csv, markdown or json');
        const path = 'evaluation-' + a.experiment.id + '.' + (format === 'markdown' ? 'md' : format);
        await writeFile(path, new ReportGenerator().generate(a, format), { flag: 'wx' });
        console.log(path);
        return;
      }
      const b = second ? await repo.load(second) : a;
      const [left = a.experiment.configs[0]!.id, right = b.experiment.configs[second ? 0 : 1]?.id] =
        flags.configs?.split(',') ?? [];
      if (!right) throw Error('Specify --configs baseline,candidate');
      const paired = compare(a, b, left, right);
      if (command === 'pair') {
        if (hash(data) !== a.experiment.hash) throw Error('Dataset mismatch');
        const cfg = loadConfig(env);
        const judge = new Judge(
          new LLMGateway(
            new OllamaProvider({
              ...cfg,
              temperature: 0,
              seed: 42,
              contextWindow: 4096,
              maxOutputTokens: 256,
            }),
            cfg.timeoutMs,
          ),
        );
        for (const r of a.results.filter((r) => r.run.config === left)) {
          const other = b.results.find(
            (s) => s.run.config === right && s.run.task === r.run.task && s.run.trial === r.run.trial,
          )!;
          print({
            task: r.run.task,
            trial: r.run.trial,
            model: cfg.model,
            ...(await judge.compare(
              data.tasks.find((t) => t.id === r.run.task)!.objective,
              r.trace.answer,
              other.trace.answer,
              [],
              signal,
            )),
          });
        }
        return;
      }
      if (command === 'compare') {
        print(paired);
        return;
      }
      const limits = {
        success: Number(flags.success ?? 0.05),
        latency: Number(flags.latency ?? 0.25),
        tokens: Number(flags['token-growth'] ?? 0.2),
        tools: Number(flags.tools ?? 0.2),
      };
      if (Object.values(limits).some((n) => !Number.isFinite(n) || n < 0)) throw Error('Invalid thresholds');
      const check = new RegressionDetector(limits).check(a, b, left, right);
      print(check);
      if (!check.passed) process.exitCode = 1;
      return;
    }
    const cfg = loadConfig(env);
    const settings = EvaluationConfig.parse({
      trials: Number(flags.trials ?? 1),
      judge: flags.judge ?? false,
      seed: Number(flags.seed ?? 42),
      temperature: Number(flags.temperature ?? 0),
      output: Number(flags.output ?? 384),
      window: Number(env.CONTEXT_WINDOW ?? 4096),
      maxTokens: Number(flags.tokens ?? 12000),
      maxDurationMs: Number(flags.timeout ?? cfg.timeoutMs),
      ...(flags.cost && { costPerMillion: Number(flags.cost) }),
    });
    const gateway = new LLMGateway(
      new OllamaProvider({
        ...cfg,
        temperature: settings.temperature,
        seed: settings.seed,
        contextWindow: settings.window,
        maxOutputTokens: settings.output,
      }),
      cfg.timeoutMs,
    );
    const name = command === 'suite' ? arg : (flags.suite ?? 'smoke');
    const suite = EvaluationSuite.parse(
      command === 'task'
        ? { id: 'individual', tasks: [arg] }
        : {
            id: name,
            tasks: flags.dataset && name === 'full' ? data.tasks.map((t) => t.id) : suites[name ?? ''],
          },
    );
    const configs = (flags.configs ?? (command === 'experiment' ? 'direct,react' : 'react'))
      .split(',')
      .map((k) => {
        const config = presets.find((c) => c.id === k);
        if (!config) throw Error('Unknown preset ' + k);
        return config;
      });
    const runner = new EvaluationRunner({
      gateway,
      durable: new CheckpointManager(new PostgresRepository(client.db)),
      memory: (project) =>
        new MemoryManager(
          new PostgresMemoryRepository(client.db),
          { kind: 'user', owner: 'evaluation', project },
          new OllamaEmbeddings(cfg.baseUrl, {
            model: env.EMBEDDING_MODEL ?? '',
            version: env.EMBEDDING_VERSION ?? '',
            dimensions: Number(env.EMBEDDING_DIMENSIONS),
          }),
          { topK: 1, extractions: 0 },
        ),
    },reliability);
    const report = await new ExperimentManager(runner, repo).run(
      data,
      { suite, configs, settings, metadata:{...await metadata(cfg.baseUrl,cfg.model),retryAttempts:reliability.config.retry.attempts} },
      signal,
    );
    console.log(new ReportGenerator().generate(report));
    if (signal.aborted) process.exitCode = 130;
  } finally {
    await reliability.shutdown(client.close);
  }
}
await main();
