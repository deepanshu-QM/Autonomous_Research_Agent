import { LLMGateway, type LLMProvider, type LLMRequest, type LLMResponse } from '@research/llm';
import { calculator, currentDateTime, ToolRegistry } from '@research/tools';
import { Planner, type Task, type PlanningConfig } from '../../src/index.ts';
import { vi, type Mock } from 'vitest';

export function task(id: string, dependencies: string[] = [], requiredCapabilities: string[] = []): Task {
  return { id, dependencies, requiredCapabilities, title: id, description: 'Read data', expectedOutcome: 'A value' };
}

export const diamond = { tasks: [
  task('T1'), task('T2', ['T1']), task('T3', ['T1']), task('T4', ['T2', 'T3']), task('T5'),
] };
export const valid = { tasks: [task('T1', [], ['calculator'])] };
export const usage = { inputTokens: 12, outputTokens: 8, totalTokens: 20 };
export function reply(plan: unknown): LLMResponse {
  return { model: 'mock', content: JSON.stringify(plan), usage };
}

type Generate = NonNullable<LLMProvider['generateWithSchema']>;

export function setup(config: Partial<PlanningConfig> = {}): {
  planner: Planner;
  generateWithSchema: Mock<Generate>;
  permissions: Set<string>;
  gateway: LLMGateway;
} {
  const registry = new ToolRegistry();
  registry.register(calculator);
  registry.register(currentDateTime);
  const generateWithSchema = vi.fn<Generate>().mockResolvedValue(reply(valid));
  const gateway = new LLMGateway({ generate: vi.fn(), generateWithSchema }, 5000);
  const permissions = new Set(['calculator:execute']);
  const planner = new Planner({ gateway, registry, permissions, config });
  return { planner, generateWithSchema, permissions, gateway };
}

export const pending = (_request: LLMRequest): Promise<LLMResponse> => new Promise(() => {});
