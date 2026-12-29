import { z } from 'zod';
import { runExample } from './example-utils.ts';

const schema = z.strictObject({
  sentiment: z.enum(['positive', 'negative', 'neutral', 'mixed']),
  confidence: z.number().min(0).max(1),
});

await runExample(schema, 'Use mixed when a review includes both praise and criticism. Rate confidence from 0 to 1. Review: The laptop is fast but the battery is disappointing.');
