import { z } from 'zod';
import { runExample } from './example-utils.ts';

const schema = z.strictObject({
  tasks: z.array(z.strictObject({
    id: z.number().int().positive(),
    description: z.string().min(1).max(160),
  })).min(1).max(3),
});

await runExample(schema, 'Suggest three short subtasks for researching the benefits of electric vehicles. Number them from 1.');
