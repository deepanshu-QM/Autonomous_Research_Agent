import { z } from 'zod';
import { runExample } from './example-utils.ts';

const schema = z.strictObject({
  name: z.string().nullable(),
  occupation: z.string().nullable(),
  country: z.string().nullable(),
  yearsOfExperience: z.number().int().nonnegative().nullable(),
});

await runExample(schema, 'Extract the facts. Use null for missing values. Mira is a software engineer in India with three years of experience.');
