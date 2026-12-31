import { it, expect } from 'vitest';
import { buildApp } from '../src/app.ts';
it('keeps liveness independent from readiness', async () => {
  const app = buildApp(async () => ({ ready: false, dependencies: [] }));
  try {
    expect((await app.inject('/health')).statusCode).toBe(200);
    expect((await app.inject('/health/ready')).statusCode).toBe(503);
  } finally {
    await app.close();
  }
});
