import type { ContextRuntime } from '../context/runtime.ts';
import { z } from 'zod';
import type { AgentConfig } from '../types.ts';
import type { ObjectiveBudget } from '../orchestration/budget.ts';
import { stable, type Session } from './checkpoints.ts';
import { Attempt } from './state.ts';

// Replay the recorded prefix of the same logical attempt. Only new IO consumes budget.
export function replay(session: Session, entry: Attempt, budget: ObjectiveBudget,
  runtime: ContextRuntime, gateway: AgentConfig['gateway'], dispatcher: AgentConfig['dispatcher']) {
  let inference = 0;
  let operation = 0;
  const { data } = session;
  const message = (value: unknown) => data.messages.push({ attempt: entry.key, message: z.json().parse(value) });
  const wrapped: Pick<AgentConfig, 'gateway' | 'dispatcher'> = {
    gateway: {
      async generateWithTools(request) {
        const saved = entry.responses[inference++];
        if (saved) return { ...saved, toolCalls: saved.toolCalls.map(({ id, ...call }) =>
          id === undefined ? call : { id, ...call }) };
        if (!data.messages.some(m => m.attempt === entry.key)) request.messages.forEach(message);
        const response = await runtime.tools(gateway, request, entry.key, entry.operations.map(op => op.key));
        const reply = Attempt.shape.responses.element.parse({
          model: response.model, content: response.content, toolCalls: response.toolCalls,
        });
        entry.responses.push(reply);
        message({ role: 'assistant', content: reply.content, toolCalls: reply.toolCalls });
        await session.save();
        return response;
      },
    },
    dispatcher: {
      registry: dispatcher.registry,
      async execute(call, context) {
        const index = operation++;
        const tool = dispatcher.registry.get(call.name);
        const safety = tool?.retrySafe ? 'safe' : tool?.externallyIdempotent ? 'external' : 'manual';
        let op = entry.operations[index];
        if (op) {
          if (op.safety !== safety || stable(op.call) !== stable(call)) session.reconcile();
          if (op.result) return op.result;
          if (safety === 'manual') session.reconcile();
        } else {
          // A fresh model call ID is not authority to repeat an external operation.
          if (safety === 'external' && data.attempts.some(a => a.operations.some(old =>
            old.call.name === call.name && stable(old.call.arguments) === stable(call.arguments)))) {
            session.reconcile();
          }
          op = Attempt.shape.operations.element.parse({
            key: entry.key + '/' + index, call, safety, status: 'pending', dispatches: 0,
          });
          entry.operations.push(op);
        }
        if (budget.check().maxToolCalls <= 0) budget.halt('max_tool_calls');
        op.dispatches++;
        // Reserve a dispatch before IO. A crash leaves a charged but unconfirmed operation.
        data.tools.push({ tool: call.name, success: false, durationMs: 0 });
        await session.save();
        await session.beforeDispatch();
        budget.check();
        const result = await dispatcher.execute(call, { ...context, idempotencyKey: op.key });
        budget.metrics.recordTool(result);
        data.tools = budget.metrics.snapshot().toolRecords;
        op.result = Attempt.shape.operations.element.shape.result.parse(result);
        op.status = !result.success && safety !== 'safe' &&
          ['TIMEOUT', 'CANCELLED', 'EXECUTION_FAILED', 'INVALID_OUTPUT'].includes(result.error.code)
          ? 'uncertain' : 'confirmed';
        message({ role: 'tool', name: call.name, id: call.id ?? null, result });
        await session.save();
        if (op.status === 'uncertain') session.reconcile();
        return result;
      },
    },
  };
  return wrapped;
}
