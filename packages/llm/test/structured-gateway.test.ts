import { afterEach, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';
import { LLMError, LLMGateway, type LLMProvider, type LLMRequest } from '../src/index.ts';

const request = { messages: [{ role: 'user', content: 'Classify' }] } as const;
const schema = z.strictObject({ ok: z.boolean() });
const good = { model: 'test', content: '{"ok":true}' };
const usage = { inputTokens: 3, outputTokens: 2, totalTokens: 5 };

function setup() {
  const generate = vi.fn(async () => good);
  const generateWithSchema = vi.fn<NonNullable<LLMProvider['generateWithSchema']>>().mockResolvedValue(good);
  return { gateway: new LLMGateway({ generate, generateWithSchema }, 1000), generateWithSchema, generate };
}

afterEach(() => { vi.useRealTimers(); });

it('rejects unsupported providers without falling back to text', async () => {
  const { generate } = setup();
  await expect(new LLMGateway({ generate }, 1000).generateStructured(request, schema))
    .rejects.toMatchObject({ code: 'STRUCTURED_OUTPUT_UNSUPPORTED' });
  expect(generate).not.toHaveBeenCalled();
});

it('returns typed data, disables thinking and leaves missing usage unknown', async () => {
  const { gateway, generateWithSchema } = setup();
  const result = await gateway.generateStructured(request, schema);
  expectTypeOf(result.data).toEqualTypeOf<{ ok: boolean }>();
  expect(result).toEqual({ model: 'test', data: { ok: true }, attempts: 1, usageComplete: false });
  expect(generateWithSchema).toHaveBeenCalledWith(expect.objectContaining(request),
    expect.objectContaining({ type: 'object' }), { thinking: false });
});

it('retries syntax and schema errors and sums only reported counts', async () => {
  const { gateway, generateWithSchema } = setup();
  generateWithSchema.mockResolvedValueOnce({ ...good, content: 'bad', usage })
    .mockResolvedValueOnce({ ...good, content: '{}' }).mockResolvedValueOnce({ ...good, usage });
  const result = await gateway.generateStructured(request, schema, { thinking: true });
  expect(result).toMatchObject({ attempts: 3, usageComplete: false,
    usage: { inputTokens: 6, outputTokens: 4, totalTokens: 10 } });
  expect(request.messages).toHaveLength(1);
  expect(generateWithSchema.mock.calls[1]?.[0].messages).toHaveLength(2);
  expect(generateWithSchema.mock.calls[2]?.[2].thinking).toBe(true);
});

it.each([0, 1, 2])('preserves final failure and usage with %i retries', async maxRetries => {
  const { gateway, generateWithSchema } = setup();
  generateWithSchema.mockResolvedValue({ ...good, content: '{}', usage });
  await expect(gateway.generateStructured(request, schema, { maxRetries })).rejects.toMatchObject({
    code: 'SCHEMA_VALIDATION_ERROR', stats: { attempts: maxRetries + 1, usageComplete: true,
      usage: { totalTokens: (maxRetries + 1) * 5 } },
  });
  expect(generateWithSchema).toHaveBeenCalledTimes(maxRetries + 1);
});

it('stops after three invalid responses by default', async () => {
  const { gateway, generateWithSchema } = setup();
  generateWithSchema.mockResolvedValue({ ...good, content: 'bad' });
  await expect(gateway.generateStructured(request, schema)).rejects.toMatchObject({ code: 'INVALID_JSON' });
  expect(generateWithSchema).toHaveBeenCalledTimes(3);
});

it.each([-1, 0.5, 3, Infinity, NaN])('rejects retry limit %s before inference', async maxRetries => {
  const { gateway, generateWithSchema } = setup();
  await expect(gateway.generateStructured(request, schema, { maxRetries })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  expect(generateWithSchema).not.toHaveBeenCalled();
});

it('rejects unsupported schemas before asking the model', async () => {
  const { gateway, generateWithSchema } = setup();
  await expect(gateway.generateStructured(request, z.date())).rejects.toMatchObject({ code: 'UNSUPPORTED_SCHEMA' });
  expect(generateWithSchema).not.toHaveBeenCalled();
});

it('cancels during validation without retrying', async () => {
  const controller = new AbortController();
  const { gateway, generateWithSchema } = setup();
  const cancelled = schema.refine(() => {
    controller.abort();
    return false;
  });
  await expect(gateway.generateStructured({ ...request, signal: controller.signal }, cancelled))
    .rejects.toMatchObject({ code: 'CANCELLED' });
  expect(generateWithSchema).toHaveBeenCalledTimes(1);
});

it('never retries transport failures', async () => {
  const { gateway, generateWithSchema } = setup();
  generateWithSchema.mockRejectedValue(new LLMError('CONNECTION_ERROR', 'offline'));
  await expect(gateway.generateStructured(request, schema)).rejects.toMatchObject({ code: 'CONNECTION_ERROR' });
  expect(generateWithSchema).toHaveBeenCalledTimes(1);
});

it('rejects pre-cancelled requests', async () => {
  const { gateway, generateWithSchema } = setup();
  await expect(gateway.generateStructured({ ...request, signal: AbortSignal.abort() }, schema))
    .rejects.toMatchObject({ code: 'CANCELLED' });
  expect(generateWithSchema).not.toHaveBeenCalled();
});

it.each(['TIMEOUT', 'CANCELLED'])('shares one deadline and stops on %s during retry', async code => {
  vi.useFakeTimers();
  const { gateway, generateWithSchema } = setup();
  const controller = new AbortController();
  generateWithSchema.mockImplementationOnce(async () => {
    await new Promise(resolve => setTimeout(resolve, 800));
    return { ...good, content: 'bad', usage };
  }).mockImplementationOnce((_req: LLMRequest) => new Promise(() => {}));
  const pending = gateway.generateStructured({ ...request, signal: controller.signal }, schema);
  const failure = expect(pending).rejects.toMatchObject({
    code, stats: { attempts: 2, usage, usageComplete: false },
  });
  await vi.advanceTimersByTimeAsync(800);
  expect(generateWithSchema).toHaveBeenCalledTimes(2);
  if (code === 'CANCELLED') controller.abort();
  await vi.advanceTimersByTimeAsync(200);
  await failure;
  expect(generateWithSchema.mock.calls[1]?.[0].signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
