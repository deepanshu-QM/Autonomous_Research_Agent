import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Test workspace source even before the first build.
  resolve: {
    alias: [{
      find: /^@research\/(queue|security|reliability|evaluation|database|agent-core|tools|metrics|llm)$/,
      replacement: fileURLToPath(new URL('./packages/', import.meta.url)).replaceAll('\\', '/') + '$1/src/index.ts',
    }],
  },
  test: {
    environment: 'node',
    include: ['{apps,packages}/*/test/**/*.test.ts'],
  },
});
