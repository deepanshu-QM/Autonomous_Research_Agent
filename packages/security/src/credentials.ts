import { CredentialReference } from './schemas.ts';
import { audit, currentSecurity } from './runtime.ts';
export interface CredentialProvider {
  deliver(reference: CredentialReference): Promise<void>;
}
export class EnvironmentCredentials implements CredentialProvider {
  constructor(
    private adapters: ReadonlyMap<string, { variable: string; receive: (secret: string) => Promise<void> }>,
    private env: NodeJS.ProcessEnv = process.env,
  ) {}
  async deliver(input: CredentialReference) {
    const ref = CredentialReference.parse(input);
    const s = currentSecurity();
    if (ref.tool.includes('/') || ref.name.includes('/')) throw Error('Invalid reference');
    const adapter = this.adapters.get(ref.tool + '/' + ref.name);
    const permission = 'credential:' + ref.name;
    const allowed = s?.policy.decide(s.context, {
      tool: ref.tool,
      permissions: [permission],
      operation: 'credential',
      risk: 'read',
      enabled: true,
      args: { reference: ref.name },
    });
    if (!adapter || !s || allowed?.effect !== 'allow') {
      await audit({ kind: 'credential', reason: 'unauthorized', decision: 'deny' });
      throw Error('Credential access denied');
    }
    await audit({ kind: 'credential', tool: ref.tool, reason: 'adapter_access', decision: 'allow' });
    if (s.context.remaining <= 0) throw Error('Credential budget exhausted');
    s.context.remaining--;
    const secret = this.env[adapter.variable];
    if (!secret) throw Error('Credential unavailable');
    try {
      await adapter.receive(secret);
    } catch {
      throw Error('Adapter failed');
    }
  }
}
