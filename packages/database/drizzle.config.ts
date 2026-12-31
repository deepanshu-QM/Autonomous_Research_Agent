import { defineConfig } from 'drizzle-kit';

export default defineConfig({ dialect: 'postgresql', schema: ['./src/schema.ts', './src/memory-schema.ts', './src/evaluation-schema.ts', './src/security-schema.ts', './src/queue-schema.ts'], out: './drizzle' });
