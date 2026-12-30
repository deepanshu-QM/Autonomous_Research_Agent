import type { LLMErrorCode, LLMGateway, TokenUsage, ToolMessage } from '@research/llm';
import type { MetricsCollector } from '@research/metrics';
import type { ToolCall, ToolDispatcher, ToolResult } from '@research/tools';

export interface ExecutionBudget {
  readonly maxIterations: number;
  readonly maxLLMCalls: number;
  readonly maxToolCalls: number;
  readonly maxTokens: number;
  readonly maxDurationMs: number;
  readonly maxConsecutiveFailures: number;
}

export type AgentStatus = 'idle' | 'running' | 'completed' | 'failed' | 'cancelled' | 'budget_exhausted';
export type BudgetReason = 'max_iterations' | 'max_llm_calls' | 'max_tool_calls' | 'max_tokens' | 'deadline_exceeded';
export type FailureReason = 'repeated_failure' | 'repeated_tool_call' | 'unrecoverable_error';
export type TerminationReason = BudgetReason | FailureReason | 'final_response' | 'user_cancelled';

export interface AgentRun {
  id: string;
  objective: string;
  status: AgentStatus;
  startedAt: string;
  finishedAt?: string;
}

export interface AgentStep {
  iteration: number;
  inferenceDurationMs: number;
  toolCalls: ToolCall[];
  observations: ToolResult[];
  usage?: TokenUsage;
  durationMs: number;
}

export interface AgentState {
  run: AgentRun;
  messages: ToolMessage[];
  steps: AgentStep[];
  consecutiveFailures: number;
  lastFailure?: string;
  toolCalls: number;
  reportedTokens: number;
}

export type AgentEvent = { runId: string; iteration: number; elapsedMs: number } & (
  | { type: 'run.started' }
  | { type: 'inference.started' }
  | { type: 'inference.completed'; durationMs: number; requested: number; usage?: TokenUsage }
  | { type: 'tool.requested'; call: ToolCall }
  | { type: 'tool.completed'; result: Extract<ToolResult, { success: true }> }
  | { type: 'tool.failed'; result: Extract<ToolResult, { success: false }> }
  | { type: 'budget.exhausted'; reason: BudgetReason }
  | { type: 'run.completed'; reason: 'final_response' }
  | { type: 'run.failed'; reason: FailureReason }
  | { type: 'run.cancelled'; reason: 'user_cancelled' }
);

export interface AgentConfig {
  gateway: Pick<LLMGateway, 'generateWithTools'>;
  dispatcher: Pick<ToolDispatcher, 'registry' | 'execute'>;
  usedUnsafe?: Set<string>;
  durableReplay?: boolean;
  context?: import('./context/runtime.ts').ContextOptions;
  contextManaged?: boolean;
  allowedTools?: ReadonlySet<string>;
  permissions: ReadonlySet<string>;
  budget?: Partial<ExecutionBudget>;
  onEvent?: (event: AgentEvent) => void;
}

export type AgentMetrics = ReturnType<MetricsCollector['snapshot']> & {
  context?: import('./context/types.ts').ContextMetrics[];
  iterations: number;
  terminationReason: TerminationReason;
};

export interface AgentResult {
  inferenceError?: LLMErrorCode;
  run: AgentRun;
  terminationReason: TerminationReason;
  answer?: string;
  steps: readonly AgentStep[];
  metrics: AgentMetrics;
}
