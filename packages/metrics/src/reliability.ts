// One collector per fixed operation. IDs belong on traces, never counter labels.
export class ReliabilityCollector {
  requests = 0;
  failures = 0;
  retries = 0;
  retried = 0;
  recovered = 0;
  timeouts = 0;
  cancellations = 0;
  transitions = 0;
  circuitRejections = 0;
  rateRejections = 0;
  queueWaitMs = 0;
  fallbacks = 0;
  checks = 0;
  available = 0;
  degraded = 0;
  totalMs = 0;
  private samples: number[] = [];
  record(duration: number, fault?: string) {
    this.samples[this.requests++ % 1024] = duration;
    this.totalMs += duration;
    if (fault) this.failures++;
    if (fault === 'timeout') this.timeouts++;
    if (fault === 'cancelled') this.cancellations++;
    if (fault === 'open') this.circuitRejections++;
    if (fault === 'backpressure' || fault === 'rate_limit') this.rateRejections++;
  }
  snapshot(queueDepth = 0, active = 0) {
    const sorted = [...this.samples].sort((a, b) => a - b);
    const percentile = (q: number) => sorted[Math.ceil(q * sorted.length) - 1] ?? null;
    const rate = (n: number, d = this.requests) => (d ? n / d : null);
    return {
      requests: this.requests,
      successRate: rate(this.requests - this.failures),
      errorRate: rate(this.failures),
      retries: this.retries,
      recoveryRate: rate(this.recovered, this.retried),
      timeouts: this.timeouts,
      timeoutRate: rate(this.timeouts),
      cancellations: this.cancellations,
      cancellationRate: rate(this.cancellations),
      transitions: this.transitions,
      circuitRejections: this.circuitRejections,
      rateRejections: this.rateRejections,
      queueWaitMs: this.queueWaitMs,
      queueDepth,
      active,
      fallbacks: this.fallbacks,
      availability: rate(this.available, this.checks),
      degraded: this.degraded,
      totalMs: this.totalMs,
      p50: percentile(0.5),
      p95: percentile(0.95),
      p99: percentile(0.99),
    };
  }
}
