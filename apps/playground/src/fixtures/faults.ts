import { FaultInjectionConfig, ReliabilityError } from '@research/reliability';
import { setTimeout as sleep } from 'node:timers/promises';

// Local test fixtures only. No env toggle or provider hot patch.
export class FaultInjectionEngine {
  private remaining: number;
  private config: FaultInjectionConfig;
  constructor(input: FaultInjectionConfig, mode: 'test' | 'playground') {
    if (process.env.NODE_ENV === 'production' || !['test', 'playground'].includes(mode))
      throw Error('Test fixtures disabled');
    this.config = FaultInjectionConfig.parse(input);
    this.remaining = input.times;
  }
  async hit(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.remaining <= 0) return;
    this.remaining--;
    const scenario = this.config.scenario;
    switch (scenario) {
      case '429':
      case '500':
      case '503':
        throw Object.assign(Error('Synthetic HTTP fault'), {
          status: Number(scenario),
          retryAfterMs: scenario === '429' ? 10 : undefined,
        });
      case 'database':
        throw new ReliabilityError('database');
      case 'conflict':
        throw Object.assign(Error('Transaction rolled back'), { code: '40001' });
      case 'slow':
        await sleep(100, undefined, { signal: signal ?? new AbortController().signal });
        return;
      case 'malformed':
        throw new ReliabilityError('invalid_response');
      case 'tool_timeout':
        throw new ReliabilityError('timeout');
      case 'interrupt':
        throw new ReliabilityError('shutdown');
      case 'saturation':
        throw new ReliabilityError('backpressure');
      case 'memory':
        throw new ReliabilityError('network');
      case 'offline':
        throw new ReliabilityError('provider');
    }
  }
}
