import { z } from 'zod';
import type { ObjectiveRun } from '../orchestration/types.ts';
import { MemoryExtractionResultSchema, type DraftMemory } from './schemas.ts';

export const Selection = z.strictObject({ indices: z.array(z.int().nonnegative()).max(5) });
export class MemoryExtractor {
  extract(run: ObjectiveRun, limit: number) {
    const candidates: DraftMemory[] = [];
    // Only record observable capability outcomes. Never retain arguments, replies or free-form reasons.
    for (const a of run.attempts.slice(-16).reverse()) {
      if (candidates.length >= limit) break;
      const task = (run.revisions[a.revision]?.previous ?? run.execution?.plan)?.tasks.find(t => t.id === a.taskId);
      const tools = task?.requiredCapabilities.filter(t => ['calculator', 'text_analyzer', 'current_datetime'].includes(t));
      if (!tools?.length || a.evaluation.status === 'uncertain') continue;
      const success = a.evaluation.status === 'success';
      const reason = a.evaluation.reason.startsWith('Missing successful observation') ? 'missing successful observation'
        : a.evaluation.reason.startsWith('Numeric answer contradicts') ? 'numeric mismatch' : undefined;
      if (!success && !reason) continue;
      if (success && !tools.every(name => a.evidence.some(e => z.object({
        observation: z.object({ tool: z.literal(name), success: z.literal(true) })
      }).safeParse(e).success))) continue;
      candidates.push({
        type: 'episodic', source: 'execution', verification: 'verified', importance: .75, confidence: 1,
        expires: null, refs: [run.id + '/' + a.revision + '/' + a.taskId + '/' + a.attempt],
        content: tools.join(', ') + (success ? ' completed with successful tool evidence.' :
          ' evaluation failed due to ' + reason + '. Check tool evidence before answering.')
      });
    }
    return MemoryExtractionResultSchema.parse({ candidates });
  }
}
