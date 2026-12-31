import { CircuitBreakerConfig, type CircuitBreakerState } from './schemas.ts';
import { classify, ReliabilityError } from './faults.ts';
export class CircuitBreaker {
  private failures: number[] = [];
  private opened = 0;
  private probes = 0;
  private generation = 0;
  private current: CircuitBreakerState = 'closed';
  readonly config: CircuitBreakerConfig;
  constructor(
    config: Partial<CircuitBreakerConfig> = {},
    private now = Date.now,
    private notify?: (s: CircuitBreakerState) => void,
  ) {
    this.config = CircuitBreakerConfig.parse(config);
  }
  get state() {
    return this.current;
  }
  private change(next: CircuitBreakerState) {
    this.current = next;
    this.generation++;
    this.probes = 0;
    this.failures = [];
    if (next === 'open') this.opened = this.now();
    try {
      this.notify?.(next);
    } catch {
      /* diagnostics only */
    }
  }
  async run<T>(operation: () => Promise<T>) {
    const cfg = this.config;
    if (this.current === 'open') {
      if (this.now() - this.opened < cfg.cooldownMs) throw new ReliabilityError('open');
      this.change('half-open');
    }
    const probing = this.current === 'half-open';
    if (probing && this.probes >= cfg.probes) throw new ReliabilityError('open');
    if (probing) this.probes++;
    const started = this.generation;
    try {
      const result = await operation();
      if (probing && started === this.generation && this.probes === 1) this.change('closed');
      return result;
    } catch (error) {
      if (started === this.generation && classify(error).outage) {
        const now = this.now();
        this.failures = this.failures.filter((at) => now - at < cfg.windowMs);
        this.failures.push(now);
        if (probing || this.failures.length >= cfg.threshold) this.change('open');
      }
      throw error;
    } finally {
      if (probing && started === this.generation) this.probes--;
    }
  }
}
