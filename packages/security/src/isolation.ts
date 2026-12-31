import { execFile } from 'node:child_process';
import { z } from 'zod';
import { SandboxConfig } from './schemas.ts';
import { audit, authorize } from './runtime.ts';
import { hasSecret } from './guardrails.ts';

const image = 'busybox@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028';
const input = z.strictObject({ text: z.string().max(10000) });
export function containerArgs(name: string, settings: SandboxConfig) {
  const limits = SandboxConfig.parse(settings);
  return [
    'run',
    '--pull=never',
    '--rm',
    '-i',
    '--name',
    z.uuid().parse(name),
    '--network=none',
    '--read-only',
    '--user=65534:65534',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--cpus=0.25',
    '--memory=' + limits.memoryMb + 'm',
    '--memory-swap=' + limits.memoryMb + 'm',
    '--pids-limit=' + limits.pids,
    '--entrypoint=/bin/env',
    image,
    '-i',
    '/bin/wc',
    '-c',
  ];
}
// Only stdin contains external data. No filenames, shell, environment forwarding or mounts.
export async function isolatedByteCount(
  value: unknown,
  signal: AbortSignal,
  grants: ReadonlySet<string>,
  config: Partial<SandboxConfig> = {},
) {
  const args = input.safeParse(value);
  if (!args.success || hasSecret(value)) {
    await audit({ kind: 'sandbox', reason: 'invalid_input', decision: 'deny' });
    throw Error('Invalid sandbox input');
  }
  const limits = SandboxConfig.parse(config);
  signal.throwIfAborted();
  if (
    !(await authorize(
      {
        tool: 'byte_count',
        operation: 'execute',
        args: args.data,
        enabled: true,
        risk: 'compute',
        permissions: ['text:analyze'],
      },
      grants,
    ))
  )
    throw Error('Sandbox denied');
  const name = crypto.randomUUID();
  const controller = AbortSignal.any([signal, AbortSignal.timeout(limits.timeoutMs)]);
  controller.throwIfAborted();
  try {
    const output = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        'docker',
        containerArgs(name, limits),
        { signal: controller, windowsHide: true, maxBuffer: 4096 },
        (error, stdout) => (error ? reject(Error('Container failed')) : resolve(stdout.trim())),
      );
      child.stdin?.on('error', () => reject(Error('Input rejected')));
      child.stdin?.end(args.data.text);
    });
    controller.throwIfAborted();
    if (!/^\d+$/.test(output) || Number(output) !== Buffer.byteLength(args.data.text))
      throw Error('Invalid byte count');
    return Number(output);
  } catch {
    await new Promise<void>((resolve) =>
      execFile('docker', ['rm', '-f', name], { timeout: 2500, windowsHide: true }, () => resolve()),
    );
    await audit({ kind: 'sandbox', reason: 'isolation_failed', decision: 'deny' });
    throw Error('Sandbox unavailable or interrupted');
  }
}
