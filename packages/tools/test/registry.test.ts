import { expect, it } from 'vitest';
import { ToolRegistry, calculator, currentDateTime } from '../src/index.ts';

it('lists serializable definitions and filters by every permission', () => {
  const registry = new ToolRegistry();
  expect(registry.list()).toEqual([]);
  registry.register(calculator);
  registry.register({ ...currentDateTime, permissions: ['clock:read', 'extra'] });
  expect(registry.get('calculator')?.name).toBe('calculator');
  expect(registry.get('constructor')).toBeUndefined();
  expect(registry.describe()).toHaveLength(2);
  const allowed = registry.describeAvailable(new Set(['clock:read', 'calculator:execute']));
  expect(allowed).toHaveLength(1);
  expect(JSON.parse(JSON.stringify(allowed))).toEqual(allowed);
  expect(allowed[0]?.parameters).toMatchObject({ type: 'object', additionalProperties: false });
  expect(allowed[0]).not.toHaveProperty('execute');
  expect(allowed[0]).not.toHaveProperty('permissions');
});

it('rejects duplicates and missing authorization requirements', () => {
  const registry = new ToolRegistry();
  expect(() => registry.register({ ...calculator, permissions: [] })).toThrow();
  expect(() => registry.register({ ...calculator, name: 'bad name' })).toThrow();
  registry.register(calculator);
  expect(() => registry.register(calculator)).toThrow('Duplicate');
});
