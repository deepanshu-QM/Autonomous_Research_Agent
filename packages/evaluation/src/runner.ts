import { observe,activeReliability,type Reliability } from '@research/reliability';
import { randomUUID } from 'node:crypto';
import { DatasetManager, hash } from './dataset.ts';
import { execute, inputOf, type Environment } from './adapters.ts';
import { TrajectoryEvaluator } from './evaluate.ts';
import { Judge } from './judge.ts';
import { aggregate } from './statistics.ts';
import {
  EvaluationDataset,
  Experiment,
  EvaluationRun,
  EvaluationResult,
  ExperimentConfiguration,
  BenchmarkReport,
  type EvaluationTask,
} from './schemas.ts';

export const presets = ['direct', 'react', 'planned', 'replanning', 'context', 'memory', 'complete'].map(
  (id, i) =>
    ExperimentConfiguration.parse({
      id,
      tools: i > 0,
      planning: i >= 2,
      replanning: [3, 4, 6].includes(i),
      optimized: i >= 4,
      memory: i >= 5,
    }),
);
export interface EvaluationRepository {
  begin(data: EvaluationDataset, e: Experiment): Promise<void>;
  start(run: EvaluationRun): Promise<void>;
  save(r: EvaluationResult): Promise<void>;
  finish(report: BenchmarkReport): Promise<void>;
  load(id: string): Promise<BenchmarkReport>;
}
export class EvaluationRunner {
  constructor(private env: Environment,private reliability?:Reliability) {}
  async task(
    t: EvaluationTask,
    c: ExperimentConfiguration,
    e: Experiment,
    run: EvaluationRun,
    signal?: AbortSignal,
  ) {
    const perform=(parent?:AbortSignal)=>{
      const limit=activeReliability()?.config.timeouts.evaluation??e.settings.maxDurationMs;
      const settings={...e.settings,maxDurationMs:Math.min(limit,e.settings.maxDurationMs)};
      const caller=parent&&signal?AbortSignal.any([signal,parent]):parent??signal;
      return observe('evaluation',()=>execute(this.env,inputOf(t),c,settings,run.id,caller),{objectiveId:run.id});
    };
    const trace=this.reliability?await this.reliability.run(perform,undefined,run.id):await perform(signal);
    const outcome = new TrajectoryEvaluator().evaluate(t, trace, e.settings);
    const result: EvaluationResult = { run, trace, ...outcome };
    if (e.settings.judge) {
      Object.assign(result.measures, { judgeCalls: 0, judgeInput: 0, judgeOutput: 0, judgeMs: 0 });
    }
    if (e.settings.judge && trace.answer && !signal?.aborted) {
      try {
        const j = await new Judge(this.env.gateway).assess(
          t.objective,
          trace.answer,
          trace.calls,
          undefined,
          signal,
        );
        result.judge = j;
        Object.assign(result.measures, {
          judgeCalls: j.calls,
          judgeInput: j.input,
          judgeOutput: j.output,
          judgeMs: j.ms,
        });
      } catch {
        trace.events.push('judge.cancelled');
        Object.assign(result.measures, {
          judgeCalls: null,
          judgeInput: null,
          judgeOutput: null,
          judgeMs: null,
        });
      }
    }
    return EvaluationResult.parse(result);
  }
  async suite(tasks: EvaluationTask[], e: Experiment, store?: EvaluationRepository, signal?: AbortSignal) {
    const results: EvaluationResult[] = [];
    for (let trial = 1; trial <= e.settings.trials; trial++)
      for (const task of tasks) {
        const order = trial % 2 ? e.configs : [...e.configs].reverse();
        for (const c of order) {
          if (signal?.aborted) return results;
          const run = EvaluationRun.parse({
            id: randomUUID(),
            experiment: e.id,
            config: c.id,
            trial,
            task: task.id,
          });
          await store?.start(run);
          const r = await this.task(task, c, e, run, signal);
          await store?.save(r);
          results.push(r);
        }
      }
    return results;
  }
}
export class ExperimentManager {
  constructor(
    private runner: EvaluationRunner,
    private store?: EvaluationRepository,
  ) {}
  async run(
    data: EvaluationDataset,
    config: Omit<Experiment, 'id' | 'dataset' | 'version' | 'hash'>,
    signal?: AbortSignal,
  ) {
    const dataset = EvaluationDataset.parse(data);
    const e = Experiment.parse({
      ...config,
      id: randomUUID(),
      dataset: data.id,
      version: data.version,
      hash: hash(dataset),
    });
    const tasks = new DatasetManager().select(dataset, e.suite);
    await this.store?.begin(dataset, e);
    const results = await this.runner.suite(tasks, e, this.store, signal);
    const metrics = Object.fromEntries(
      e.configs.map((c) => [c.id, aggregate(results.filter((r) => r.run.config === c.id))]),
    );
    const report = BenchmarkReport.parse({ experiment: e, results, metrics });
    await this.store?.finish(report);
    return report;
  }
}
