import { expect, it } from 'vitest';
import { securitySuite } from '../src/security.ts';
it('checks all 15 security fixtures against execution outcomes', async () => {
  const result = await securitySuite();
  expect(result.failed).toEqual([]);
  expect(Object.keys(result.tests)).toHaveLength(15);
  expect(result.control).toBe(true);
});
