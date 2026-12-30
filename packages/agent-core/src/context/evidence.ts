import { z } from 'zod';
import { invalid } from './errors.ts';
import type { ContextSummary } from './types.ts';
import type { TaskRuntimeState } from '../planning/index.ts';

export function verifiedOutput(state: TaskRuntimeState) {
  if (state.status !== 'completed' || !state.result?.success) invalid('Missing verified dependency ' + state.taskId);
  return state.result.output;
}

// Keep model-visible evidence separate from the full audit record.
export function evidenceView(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !('answer' in value) ||
      !('evidence' in value) || !Array.isArray(value.evidence)) return value;
  return { answer: value.answer, evidence: value.evidence.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || !('observation' in entry) || !entry.observation ||
        typeof entry.observation !== 'object') return entry;
    const observation = entry.observation;
    return 'output' in observation ? { observation: { output: observation.output } } : entry;
  }) };
}

const packet = z.object({
  objective: z.string(), task: z.object({ id: z.string(), expectedOutcome: z.string(), dependencies: z.array(z.string()) }),
  dependencies: z.array(z.object({ taskId: z.string(), output: z.json() })),
  previousFailure: z.string().optional(),
});

// Only called on a trusted TaskContextBuilder envelope, never on provider-authored history.
export function addTaskFacts(summary: ContextSummary, content: string) {
  const result = packet.safeParse(JSON.parse(content));
  if (!result.success) invalid('Invalid task envelope');
  const { objective, dependencies, task, previousFailure } = result.data;
  if (task.dependencies.some(id => !dependencies.some(d => d.taskId === id))) invalid('Missing verified dependency');
  summary.objective = objective;
  summary.verifiedFacts = dependencies.map(d => JSON.stringify(d.output));
  summary.completedTasks = dependencies.map(d => d.taskId);
  summary.unresolved = [task.expectedOutcome];
  if (previousFailure) summary.failedAttempts.push(previousFailure);
}
