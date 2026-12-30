import { verifiedOutput } from '../context/evidence.ts';
import type { TaskRuntimeState } from '../planning/index.ts';

export function synthesize(states: TaskRuntimeState[]) {
  const lines: string[] = [];
  for (const state of states) {
    if (state.status !== 'completed' || !state.result?.success) continue;
    const output = verifiedOutput(state);
    if (output && typeof output === 'object' && 'answer' in output && typeof output.answer === 'string') {
      lines.push(state.taskId + ': ' + output.answer);
    }
  }
  return lines.join('\n');
}
