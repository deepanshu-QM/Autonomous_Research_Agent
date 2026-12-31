import { ReliabilityError } from './faults.ts';
export class Deadline {
  readonly expires: number;
  readonly signal: AbortSignal;
  private controller = new AbortController();
  private timer: ReturnType<typeof setTimeout>;
  constructor(ms: number, signal?: AbortSignal, parent?: Deadline) {
    this.expires = Math.min(Date.now() + ms, parent?.expires ?? Infinity);
    this.signal = AbortSignal.any([
      this.controller.signal,
      ...(signal ? [signal] : []),
      ...(parent ? [parent.signal] : []),
    ]);
    this.timer = setTimeout(
      () => this.controller.abort(new ReliabilityError('timeout')),
      Math.max(0, this.expires - Date.now()),
    );
  }
  check() {
    this.signal.throwIfAborted();
    if (Date.now() >= this.expires) throw new ReliabilityError('timeout');
  }
  close() {
    clearTimeout(this.timer);
  }
  async wait<T>(operation: () => Promise<T>) {
    this.check();
    let stop: () => void;
    const aborted = new Promise<never>((_, reject) => {
      stop = () => reject(this.signal.reason);
      this.signal.addEventListener('abort', stop, { once: true });
    });
    try {
      const value = await Promise.race([operation(), aborted]);
      this.check();
      return value;
    } finally {
      this.signal.removeEventListener('abort', stop!);
    }
  }
}
