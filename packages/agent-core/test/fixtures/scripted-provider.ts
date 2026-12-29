import { LLMGateway, type LLMProvider, type ToolRequest, type ToolResponse } from '@research/llm';
import { ToolDispatcher, ToolRegistry, calculator, currentDateTime, textAnalyzer, type ToolCall } from '@research/tools';
import { Agent, type AgentConfig, type AgentEvent } from '../../src/index.ts';

type Reply = ToolResponse | ((request: ToolRequest) => Promise<ToolResponse>);

class ScriptedProvider implements LLMProvider {
  readonly requests: ToolRequest[] = [];
  private readonly replies: Reply[];

  constructor(replies: Reply[]) { this.replies = [...replies]; }

  async generate(): Promise<never> { throw new Error('Unexpected text generation'); }

  async generateWithTools(request: ToolRequest) {
    this.requests.push(request);
    const reply = this.replies.shift();
    if (!reply) throw new Error('Unexpected inference');
    return typeof reply === 'function' ? reply(request) : reply;
  }
}

export const answer: ToolResponse = { model: 'mock', content: 'Done', toolCalls: [] };
export const call: ToolCall = { id: 'a', name: 'calculator', arguments: { operation: 'multiply', a: 25, b: 8 } };
export const second: ToolCall = { id: 'b', name: 'calculator', arguments: { operation: 'subtract', a: 200, b: 35 } };
export const invalid: ToolCall = { ...call, arguments: { operation: 'divide', a: 10, b: 0 } };
export const calls = (...toolCalls: ToolCall[]): ToolResponse => ({ ...answer, content: '', toolCalls });
export const pending = async (): Promise<ToolResponse> => new Promise(() => {});

export function setup(replies: Reply[], options: Partial<AgentConfig> = {}) {
  const provider = new ScriptedProvider(replies);
  const registry = new ToolRegistry();
  registry.register(calculator);
  registry.register(currentDateTime);
  registry.register(textAnalyzer);
  const events: AgentEvent[] = [];
  const dispatcher = new ToolDispatcher(registry);
  const agent = new Agent({
    gateway: new LLMGateway(provider, 10000), dispatcher,
    permissions: new Set(['calculator:execute']), onEvent: event => events.push(event), ...options,
  });
  return { agent, dispatcher, events, requests: provider.requests, registry };
}
