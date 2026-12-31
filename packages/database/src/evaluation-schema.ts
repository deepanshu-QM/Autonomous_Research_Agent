import { pgTable, uuid, text, jsonb, integer, timestamp, unique, primaryKey } from 'drizzle-orm/pg-core';
import { runs } from './schema.ts';
const created = () => timestamp({ withTimezone: true }).defaultNow().notNull();
export const datasets = pgTable(
  'evaluation_datasets',
  {
    hash: text().primaryKey(),
    name: text().notNull(),
    version: text().notNull(),
    payload: jsonb().notNull(),
    created: created(),
  },
  (t) => [unique().on(t.name, t.version)],
);
export const experiments = pgTable('evaluation_experiments', {
  id: uuid().primaryKey(),
  dataset: text()
    .notNull()
    .references(() => datasets.hash),
  payload: jsonb().notNull(),
  created: created(),
});
const experiment = () =>
  uuid()
    .notNull()
    .references(() => experiments.id);
export const configs = pgTable(
  'experiment_configurations',
  {
    id: uuid().defaultRandom().primaryKey(),
    experiment: experiment(),
    name: text().notNull(),
    payload: jsonb().notNull(),
  },
  (t) => [unique().on(t.experiment, t.name)],
);
export const trials = pgTable(
  'evaluation_runs',
  {
    id: uuid().primaryKey(),
    configuration: uuid()
      .notNull()
      .references(() => configs.id),
    task: text().notNull(),
    trial: integer().notNull(),
    created: created(),
  },
  (t) => [unique().on(t.configuration, t.task, t.trial)],
);
export const results = pgTable('task_evaluation_results', {
  run: uuid()
    .primaryKey()
    .references(() => trials.id),
  objective: uuid().references(() => runs.id),
  payload: jsonb().notNull(),
  created: created(),
});
export const scores = pgTable(
  'evaluation_scores',
  {
    run: uuid()
      .notNull()
      .references(() => results.run),
    ordinal: integer().notNull(),
    payload: jsonb().notNull(),
  },
  (t) => [primaryKey({ columns: [t.run, t.ordinal] })],
);
export const aggregates = pgTable('experiment_metrics', {
  experiment: experiment().primaryKey(),
  payload: jsonb().notNull(),
  created: created(),
});
