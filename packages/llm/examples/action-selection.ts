import { z } from 'zod';
import { runExample } from './example-utils.ts';

const schema = z.strictObject({
  action: z.enum(['search', 'summarize', 'answer', 'clarify']),
  reason: z.string().min(1).max(200),
});

await runExample(schema, 'Suggest one action. Give a reason in one complete sentence under 12 words. Request: Find recent papers on solar cells.');
