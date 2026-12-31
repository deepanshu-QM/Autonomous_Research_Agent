import { activeReliability, classify, guarded, checkCurrentDeadline } from '@research/reliability';

// A retry repeats the whole transaction. Only a confirmed rollback allows a write retry.
export function databaseCall<T>(kind: 'read' | 'write', fn: () => Promise<T>) {
  const rt = activeReliability();
  if (!rt) return fn();
  const execute = () =>
    guarded('database', undefined, async () => {
      const result = await fn();
      checkCurrentDeadline();
      return result;
    });
  return rt.retrySafe(
    'database',
    undefined,
    execute,
    Date.now() + rt.config.timeouts.database,
    (error) => kind === 'read' || classify(error).category === 'conflict',
  );
}
