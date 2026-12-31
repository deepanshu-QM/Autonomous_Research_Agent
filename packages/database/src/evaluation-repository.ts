import {hasSecret} from '@research/security';
import { databaseCall } from './reliable.ts';
import { checkCurrentDeadline } from '@research/reliability';
import { z } from 'zod';
import { and, eq, asc } from 'drizzle-orm';
import {
  BenchmarkReport,
  Experiment,
  type EvaluationDataset,
  type EvaluationResult,
  type EvaluationRun,
  type EvaluationRepository,
} from '@research/evaluation';
import type { connect } from './client.ts';
import { aggregates, configs, datasets, experiments, trials, results, scores } from './evaluation-schema.ts';

export class PostgresEvaluationRepository implements EvaluationRepository {
  constructor(private db: ReturnType<typeof connect>['db']) {}
  async begin(data: EvaluationDataset, e: Experiment) {
    if(hasSecret([data,e]))throw Error('Sensitive evaluation record rejected');
    return databaseCall('write',async()=>{
      await this.db.transaction(async (tx) => {
        await tx
          .insert(datasets)
          .values({ hash: e.hash, name: data.id, version: data.version, payload: data })
          .onConflictDoNothing({ target: datasets.hash });
        const { configs: variants, ...payload } = e;
        await tx.insert(experiments).values({ id: e.id, dataset: e.hash, payload });
        await tx.insert(configs).values(variants.map((c) => ({ experiment: e.id, name: c.id, payload: c })));
        checkCurrentDeadline();
      });
    });
  }
  async start(run: EvaluationRun) {
    if(hasSecret(run))throw Error('Sensitive evaluation record rejected');
    return databaseCall('write',async()=>{
      const [c] = await this.db
        .select()
        .from(configs)
        .where(and(eq(configs.experiment, run.experiment), eq(configs.name, run.config)));
      if (!c) throw Error('Configuration missing');
      await this.db
        .insert(trials)
        .values({ id: run.id, configuration: c.id, trial: run.trial, task: run.task });
    });
  }
  async save(r: EvaluationResult) {
    if(hasSecret(r))throw Error('Sensitive evaluation record rejected');
    return databaseCall('write',async()=>{
      const { scores: checks, ...payload } = r;
      await this.db.transaction(async (tx) => {
        await tx.insert(results).values({ run: r.run.id, objective: r.trace.objectiveId ?? null, payload });
        await tx.insert(scores).values(checks.map((s, ordinal) => ({ run: r.run.id, ordinal, payload: s })));
        checkCurrentDeadline();
      });
    });
  }
  async finish(report: BenchmarkReport) {
    if(hasSecret(report))throw Error('Sensitive evaluation record rejected');
    return databaseCall('write',async()=>{
      await this.db.insert(aggregates).values({ experiment: report.experiment.id, payload: report.metrics });
    });
  }
  async load(id: string) {
    return databaseCall('read',async()=>{
      const [e] = await this.db.select().from(experiments).where(eq(experiments.id, id));
      if (!e) throw Error('Unknown experiment');
      const variants = await this.db.select().from(configs).where(eq(configs.experiment, id));
      const experiment = Experiment.parse({
        ...z.record(z.string(), z.json()).parse(e.payload),
        configs: variants.map((v) => v.payload),
      });
      const rows = await this.db
        .select({ id: trials.id, payload: results.payload })
        .from(trials)
        .innerJoin(configs, eq(configs.id, trials.configuration))
        .leftJoin(results, eq(results.run, trials.id))
        .where(eq(configs.experiment, id))
        .orderBy(asc(trials.created));
      const [summary] = await this.db.select().from(aggregates).where(eq(aggregates.experiment, id));
      const pending = rows.filter((r) => !r.payload);
      if (!summary || pending.length)
        throw Error('Interrupted experiment. Pending trial IDs ' + pending.map((p) => p.id).join(','));
      const checks = await this.db
        .select({ run: scores.run, payload: scores.payload })
        .from(scores)
        .innerJoin(trials, eq(trials.id, scores.run))
        .innerJoin(configs, eq(configs.id, trials.configuration))
        .where(eq(configs.experiment, id))
        .orderBy(asc(scores.ordinal));
      return BenchmarkReport.parse({
        experiment,
        metrics: summary.payload,
        results: rows.map((r) => ({
          ...z.record(z.string(), z.json()).parse(r.payload),
          scores: checks.filter((c) => c.run === r.id).map((c) => c.payload),
        })),
      });
    });
  }
}
