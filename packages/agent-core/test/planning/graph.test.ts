import { expect, it } from 'vitest';
import { topologicalOrder } from '../../src/planning/graph.ts';
import { diamond, task } from './fixtures.ts';

it('sorts a reversed sequential plan', () => {
  expect(topologicalOrder([task('T3', ['T2']), task('T2', ['T1']), task('T1')])).toEqual(['T1', 'T2', 'T3']);
});

it('keeps independent roots in input order', () => {
  expect(topologicalOrder([task('T3'), task('T1'), task('T2')])).toEqual(['T3', 'T1', 'T2']);
});

it('sorts a diamond with a disconnected root without mutating the input', () => {
  const before = structuredClone(diamond);
  const order = topologicalOrder(diamond.tasks);
  expect(order).toEqual(['T1', 'T5', 'T2', 'T3', 'T4']);
  expect(topologicalOrder(diamond.tasks)).toEqual(order);
  expect(diamond).toEqual(before);
});

it('detects a cycle even when another component sorts successfully', () => {
  expect(topologicalOrder([task('T1'), task('T2', ['T3']), task('T3', ['T2'])])).toBeUndefined();
});
