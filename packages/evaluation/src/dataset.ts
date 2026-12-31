import {hasSecret} from '@research/security';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Ajv } from 'ajv';
import { EvaluationDataset, EvaluationSuite } from './schemas.ts';

export const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
export function validateSchema(schema: object) {
  return new Ajv({ strict: true, ownProperties: true, addUsedSchema: false }).compile(schema);
}
export class DatasetManager {
  async load(path: string) {
    const text = await readFile(path, 'utf8');
    return this.parse(text, path.endsWith('.jsonl'));
  }
  parse(text: string, jsonl = false) {
    if(hasSecret(text))throw Error('Sensitive dataset rejected');
    const lines = jsonl
      ? text
          .trim()
          .split(/\r?\n/)
          .map((s) => JSON.parse(s) as unknown)
      : [];
    const data = EvaluationDataset.parse(
      jsonl
        ? {
            ...z.strictObject({ id: z.string(), version: z.string() }).parse(lines[0]),
            tasks: lines.slice(1),
          }
        : JSON.parse(text),
    );
    for (const t of data.tasks) for (const c of t.criteria) if (c.kind === 'schema') validateSchema(c.schema);
    return data;
  }
  select(data: EvaluationDataset, suite: EvaluationSuite) {
    return EvaluationSuite.parse(suite).tasks.map((id) => {
      const t = data.tasks.find((t) => t.id === id);
      if (!t) throw Error('Unknown task ' + id);
      return t;
    });
  }
}
