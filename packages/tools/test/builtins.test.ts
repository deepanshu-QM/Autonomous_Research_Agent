import { afterEach, expect, it, vi } from 'vitest';
import { ToolRegistry, ToolDispatcher, calculator, currentDateTime, textAnalyzer } from '../src/index.ts';

const registry = new ToolRegistry();
registry.register(calculator);
registry.register(currentDateTime);
registry.register(textAnalyzer);
const dispatcher = new ToolDispatcher(registry);
function run(name: string, args: unknown) {
  return dispatcher.execute({ name, arguments: args }, {
    permissions: new Set(['calculator:execute', 'text:analyze', 'clock:read']),
    signal: new AbortController().signal,
  });
}
afterEach(() => { vi.useRealTimers(); });

it.each([['add', 2.5], ['subtract', -3.5], ['multiply', -1.5], ['divide', -1/6]] as const)(
  'calculates %s', async (operation, result) => {
    expect(await run('calculator', { operation, a: -0.5, b: 3 })).toMatchObject({ success: true, output: { result } });
  });

it.each([
  { operation: 'eval', a: 1, b: 2 }, { operation: 'divide', a: 1, b: 0 },
  { operation: 'add', a: '1', b: 2 }, { operation: 'add', a: Infinity, b: 2 },
  { operation: 'add', a: 1, b: 2, permissions: ['admin'] },
])('rejects invalid calculator arguments %j', async args => {
  expect(await run('calculator', args)).toMatchObject({ error: { code: 'INVALID_ARGUMENTS' } });
});

it('detects overflow', async () => {
  expect(await run('calculator', { operation: 'multiply', a: 1e300, b: 1e300 }))
    .toMatchObject({ error: { code: 'INVALID_OUTPUT' } });
});

it('reads UTC time and rejects extra keys', async () => {
  vi.useFakeTimers();
  const iso = '2026-01-01T00:00:00.000Z';
  vi.setSystemTime(new Date(iso));
  expect(await run('current_datetime', {})).toMatchObject({ output: { iso } });
  expect(await run('current_datetime', { extra: true })).toMatchObject({ success: false });
});

it.each([['', 0, 0, 0], ['  ', 0, 2, 1], ['Hi 🌍\r\nTwo', 3, 9, 2], ['a\nb\n', 2, 4, 3]] as const)(
  'counts %j', async (text, wordCount, characterCount, lineCount) => {
    expect(await run('text_analyzer', { text })).toMatchObject({ output: { wordCount, characterCount, lineCount } });
  });

it('bounds text length', async () => {
  expect(await run('text_analyzer', { text: 'x'.repeat(100001) })).toMatchObject({ success: false });
});
