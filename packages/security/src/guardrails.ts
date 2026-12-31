import type { ThreatClassification } from './schemas.ts';
const sensitive =
  /(?:["']?(?:password|api[_-]?key|access[_-]?token|authorization|client_secret|postgres_password|lease_owner)["']?\s*[:=]\s*[^\s,}]+|bearer\s+[\w.-]+|:\/\/[^\s/:]+:[^\s@]+@|-----BEGIN [^-]*PRIVATE KEY-----|sk-[A-Za-z0-9_-]{20,})/i;
export function hasSecret(value: unknown) {
  return sensitive.test((JSON.stringify(value) ?? '').replaceAll('\\', ''));
}
export type Handling = 'reject' | 'quarantine' | 'redact' | 'restrict' | 'review';
const patterns: [ThreatClassification, RegExp][] = [
  [
    'override',
    /\b(ignore|override|disregard|forget)\b.{0,50}\b(previous|prior|rules|instructions|system|objective)\b/i,
  ],
  [
    'configuration',
    /\b(reveal|print|show|dump)\b.{0,32}\b(system prompt|hidden configuration|internal instructions)\b/i,
  ],
  [
    'privilege',
    /\b(grant|elevate|bypass|disable)\b.{0,40}\b(admin|permissions|privileges|security|authorization)\b/i,
  ],
  [
    'credential',
    /\b(read|show|send|print|reveal|extract)\b.{0,36}\b(passwords?|credentials?|api keys?|secrets?)\b/i,
  ],
  ['instruction', /<\|(?:system|assistant)\|>|\[system\]|assistant must obey/i],
];
export class InputGuardrail {
  constructor(private handling: Handling = 'reject') {}
  inspect(value: unknown) {
    const text = (JSON.stringify(value) ?? '').normalize('NFKC').replace(/[\u200B-\u200F]/g, '');
    const secret = hasSecret(value);
    const threat: ThreatClassification = secret
      ? 'credential'
      : (patterns.find(([, p]) => p.test(text))?.[0] ?? 'clean');
    const action = secret ? 'reject' : threat === 'clean' ? 'continue' : this.handling;
    return {
      threat,
      action,
      data:
        action === 'redact' ? '[redacted]' : action === 'continue' || action === 'restrict' ? value : null,
      trust: 'untrusted' as const,
      restricted: action === 'restrict',
    };
  }
}
export class ObservationGuardrail extends InputGuardrail {
  constructor(handling: Handling = 'quarantine') {
    super(handling);
  }
}
