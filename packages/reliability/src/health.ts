import { Deadline } from './deadline.ts';
import { classify } from './faults.ts';
import type { DependencyHealth, Domain } from './schemas.ts';
import type { Reliability } from './runtime.ts';
export interface Probe {
  name: string;
  domain: Domain;
  required: boolean;
  check: (signal: AbortSignal) => Promise<unknown>;
}
export async function health(runtime: Reliability, probes: Probe[], ms = 2000) {
  const dependencies: DependencyHealth[] = await Promise.all(
    probes.map(async (p) => {
      const d = new Deadline(ms);
      const stats = runtime.metrics(p.domain);
      const start = performance.now();
      stats.checks++;
      try {
        await runtime.observe('health', () => d.wait(() => p.check(d.signal)));
        stats.available++;
        return { name: p.name, required: p.required, available: true, ms: performance.now() - start };
      } catch (error) {
        return {
          name: p.name,
          required: p.required,
          available: false,
          fault: classify(error, p.domain).category,
          ms: performance.now() - start,
        };
      } finally {
        d.close();
      }
    }),
  );
  return {
    live: true,
    ready: runtime.accepting && dependencies.every((p) => !p.required || p.available),
    dependencies,
  };
}
export function ollamaProbe(base: string, model: string, version?: string): Probe {
  return {
    name: version ? 'embeddings' : 'ollama',
    domain: version ? 'embedding' : 'inference',
    required: !version,
    async check(signal) {
      const response = await fetch(base.replace(/\/$/, '') + '/api/tags', { signal, redirect: 'error' });
      if (!response.ok) throw Object.assign(Error('Dependency unavailable'), { status: response.status });
      const data = (await response.json()) as { models: { name: string; digest: string }[] };
      if (
        !data.models.some(
          (m) => (m.name === model || m.name === model + ':latest') && (!version || m.digest === version),
        )
      )
        throw Error('Missing model');
    },
  };
}
