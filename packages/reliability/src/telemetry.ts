import { AsyncLocalStorage } from 'node:async_hooks';
import { pino, type DestinationStream } from 'pino';
import { trace, ROOT_CONTEXT, SpanStatusCode, type Span } from '@opentelemetry/api';
import {
  TracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
  ConsoleSpanExporter,
  BatchSpanProcessor,
} from '@opentelemetry/sdk-trace';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { classify } from './faults.ts';
import { ReliabilityEvent, type Operation, type ReliabilityConfig } from './schemas.ts';

export interface Correlation {
  objectiveId?: string;
  revisionId?: number;
  taskId?: string;
  attemptId?: number;
  toolId?: string;
}
type Fields = Record<string, string | number>;
const remote = new AsyncLocalStorage<string>();
export function withTrace<T>(value:string|undefined,fn:()=>Promise<T>){
 return value&&/^[a-f0-9]{32}-[a-f0-9]{16}-[01]$/.test(value)?remote.run(value,fn):fn();
}
export function traceHeader(){
 const s=current.getStore()?.span?.spanContext();
 return s?[s.traceId,s.spanId,s.traceFlags&1].join('-'):remote.getStore();
}
const current = new AsyncLocalStorage<{ span: Span | undefined; fields: Fields }>();
function sanitize(ids: Correlation) {
  const fields: Fields = { ...current.getStore()?.fields };
  for (const k of ['objectiveId', 'taskId', 'toolId', 'revisionId', 'attemptId'] as const) {
    const v = ids[k];
    if (typeof v === 'number' && Number.isSafeInteger(v)) fields[k] = v;
    if (typeof v === 'string' && /^(?:[0-9a-f-]{36}|T[1-9]\d{0,15})$/i.test(v)) fields[k] = v;
  }
  return fields;
}
export class Telemetry {
  readonly memory = new InMemorySpanExporter();
  private provider?: TracerProvider;
  private log;
  failures = 0;
  constructor(config: ReliabilityConfig, destination?: DestinationStream) {
    this.log = pino(
      {
        level: config.logging,
        base: null,
        redact: {
          paths: ['authorization', 'password', 'apiKey', 'arguments', 'headers', 'connectionString'],
          remove: true,
        },
      },
      destination ?? process.stderr,
    );
    if (config.tracing === 'off') return;
    if (config.tracing === 'otlp') {
      const url = new URL(config.otlp ?? 'http://127.0.0.1:4318/v1/traces');
      if (
        !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        url.protocol !== 'http:' ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        throw Error('Only explicit loopback collectors supported');
      this.provider = new TracerProvider({
        spanProcessors: [
          new BatchSpanProcessor({
            exporter: new OTLPTraceExporter({ url: url.href, timeoutMillis: 1500 }),
            maxQueueSize: 256,
            maxExportBatchSize: 32,
          }),
        ],
      });
    } else {
      const exporter = config.tracing === 'memory' ? this.memory : new ConsoleSpanExporter();
      this.provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
    }
  }
  event(event: ReliabilityEvent, level: 'debug' | 'info' | 'warn' | 'error' | 'fatal' = 'info') {
    try {
      const e = ReliabilityEvent.parse(event);
      const store = current.getStore(),
        ids = store?.span?.spanContext();
      this.log[level]({ ...e, ...store?.fields, traceId: ids?.traceId, spanId: ids?.spanId });
      store?.span?.addEvent(e.outcome, {
        operation: e.operation,
        ...(e.category && { category: e.category }),
        ...(e.state && { state: e.state }),
      });
    } catch {
      this.failures++;
    }
  }
  queueDelay(startTime:Date,objectiveId:string){
    const parent=current.getStore()?.span;
    if(!parent||startTime.getTime()>Date.now())return;
    try{
      this.provider?.getTracer('research-agent').startSpan('queue_wait',{
        startTime,attributes:{objectiveId}
      },trace.setSpan(ROOT_CONTEXT,parent)).end();
    }catch{this.failures++}
  }
  async span<T>(name: Operation, fn: () => Promise<T>, ids: Correlation = {}): Promise<T> {
    const fields = sanitize(ids);
    const parent = current.getStore()?.span;
    const [traceId,spanId,flags]=(remote.getStore()??'').split('-');
    const root=traceId&&spanId?trace.setSpanContext(ROOT_CONTEXT,{traceId,spanId,traceFlags:Number(flags),isRemote:true}):ROOT_CONTEXT;
    let span: Span | undefined;
    try {
      span = this.provider
        ?.getTracer('research-agent')
        .startSpan(name, { attributes: fields }, parent ? trace.setSpan(ROOT_CONTEXT, parent) : root);
    } catch {
      this.failures++;
    }
    return current.run({ span, fields }, async () => {
      try {
        return await fn();
      } catch (error) {
        span?.setStatus({ code: SpanStatusCode.ERROR, message: classify(error).category });
        throw error;
      } finally {
        try {
          span?.end();
        } catch {
          this.failures++;
        }
      }
    });
  }
  async close() {
    try {
      this.log.flush();
      await this.provider?.forceFlush();
      await this.provider?.shutdown();
    } catch {
      this.failures++;
    }
  }
}
