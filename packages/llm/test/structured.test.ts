import { expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { parseStructured, toJsonSchema } from '../src/structured.ts';

const schema = z.strictObject({ label: z.enum(['yes', 'no']), score: z.number().min(0).max(1) });

it('converts the contract and infers its output', async () => {
  expect(toJsonSchema(schema)).toMatchObject({
    type: 'object', required: ['label', 'score'], additionalProperties: false,
    properties: { score: { minimum: 0, maximum: 1 } },
  });
  const value = await parseStructured('{"label":"yes","score":0.9}', schema);
  expectTypeOf(value).toEqualTypeOf<{ label: 'yes' | 'no'; score: number }>();
  expect(value.score).toBe(0.9);
});

it.each(['', 'markdown: {}', '{"label":"yes",}', '```json\n{}\n```'])('rejects invalid JSON %s', async text => {
  await expect(parseStructured(text, schema)).rejects.toMatchObject({ code: 'INVALID_JSON' });
});

it.each(['{}', '{"label":"maybe","score":0}', '{"label":"yes","score":2}',
  '{"label":"yes","score":"1"}', '{"label":"yes","score":0,"extra":true}'])(
  'rejects data outside the original contract %s', async text => {
    await expect(parseStructured(text, schema)).rejects.toMatchObject({ code: 'SCHEMA_VALIDATION_ERROR' });
  },
);

it('enforces refinements that the provider cannot see', async () => {
  const even = z.number().refine(async n => n % 2 === 0);
  await expect(parseStructured('3', even)).rejects.toMatchObject({ code: 'SCHEMA_VALIDATION_ERROR' });
});

it('rejects unrepresentable output schemas', () => {
  expect(() => toJsonSchema(z.string().transform(s => s.length))).toThrow('Cannot convert');
});
