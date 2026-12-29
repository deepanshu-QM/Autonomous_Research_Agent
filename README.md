# Autonomous research agent

Milestone 5 adds a bounded, single-agent runtime. The existing single-round playground remains available. Fastify still exposes only the health check. Tests run without Ollama.

## Run the autonomous agent

From the repository root use pnpm 11.25.0, Bun 1.3.9 and Node 22.18.0. Start Ollama locally and confirm that qwen3:4b is installed. Set OLLAMA_MODEL to the exact installed tag in the root .env file.

```powershell
pnpm install --frozen-lockfile
if (!(Test-Path .env)) { Copy-Item .env.example .env }
ollama list
pnpm agent "Use calculator for 12 times 5, then use calculator to add 8 to the result. Give only the answer."
bun run agent "Count the words in 'one two three' and get the current UTC time."
```

Ctrl+C cancels the run. The CLI prints event JSON followed by the status, answer when available, and metrics. Timing and tool choice depend on the model. A final answer means the model stopped requesting tools. Verify it against observations. Terminal output can contain input data and tool arguments. Use non-sensitive examples. The CLI truncates long strings in event output and never requests a reasoning trace.

### Configure the runtime

The following example assumes an initialized LLMGateway and ToolDispatcher like those in apps/playground/src/agent.ts.

```ts
import { Agent } from '@research/agent-core';

const agent = new Agent({
  gateway, dispatcher,
  permissions: new Set(['calculator:execute']),
  budget: { maxIterations: 4, maxToolCalls: 3 },
  onEvent: event => console.log(event.type, event.iteration),
});
const controller = new AbortController();
const result = await agent.run('Calculate 17 times 5.', controller.signal);
console.log(result.terminationReason, result.answer);
```

| Trusted budget key | Default | What counts |
| --- | ---: | --- |
| maxIterations | 8 | Each turn starts one inference and handles its calls. |
| maxLLMCalls | 8 | Inference attempts, including failed calls. Currently one per iteration. |
| maxToolCalls | 10 | Dispatch attempts, including denied or invalid calls. Zero hides all tools. |
| maxTokens | 12000 | Cumulative provider-reported input and output tokens. |
| maxDurationMs | 600000 | Wall time across all inference and tools in one run. |
| maxConsecutiveFailures | 3 | Failed dispatches since the last successful tool. |

Budget values must be positive safe integers except maxToolCalls, which also accepts zero. The run timer is capped at 2147483647 ms. The existing LLM_TIMEOUT_MS applies separately to each inference. An earlier gateway timeout ends the run with unrecoverable_error and inferenceError TIMEOUT. A run deadline yields deadline_exceeded. Individual tool timeouts are recoverable observations. Cancellation is cooperative and cannot forcibly terminate blocking JavaScript or guarantee immediate server shutdown.

Usage arrives after inference, so a response can cross the token threshold. An already returned final answer is retained. No further inference or dispatch starts at that threshold. Missing usage remains unknown and usageComplete becomes false. The other limits still apply. Conversation history is resubmitted each turn and can exceed model context capacity independently of the cumulative token limit. No persistent memory or summarization is used.

### Follow the execution loop

1. In packages/agent-core/src/types.ts, AgentConfig defines trusted dependencies. AgentRun identifies an execution. AgentState holds transient messages, steps and failure counters. AgentEvent describes observable progress. AgentResult returns terminal status, steps and metrics without the raw conversation.
2. In budget.ts, resolveBudget merges and freezes limits. In agent.ts, the constructor copies permissions. Each Agent.run creates a fresh ID, history, collector and deadline. A blank objective is rejected before the run begins.
3. The loop checks remaining limits, records an AgentStep and sends the conversation and permitted definitions through generateWithTools. A nonempty response with no calls completes the run. Empty answers fail. When the last tool slot has been used, a remaining inference can still produce a final answer with no tools advertised.
4. An oversized batch stops before its first dispatch. Otherwise the original assistant message is appended once. Calls run sequentially with matching IDs. Only validated tool outputs or sanitized errors are appended as observations. A deadline, cancellation or repeated failure can interrupt a batch. A stopped run sends no incomplete history back to the model.
5. A failed tool can be corrected on the next turn. Two adjacent failures with the same tool and JSON arguments stop the run even if call IDs or object key order differ. A successful dispatch resets both checks. Repeated successes remain bounded by turn, call and time limits.
6. finish emits one terminal event and returns the reason and metrics. The terminal statuses are completed, failed, cancelled and budget_exhausted. A finally block removes the deadline timer. The metrics collector stores per-tool timings without storing argument payloads.

### Test the runtime offline

```powershell
pnpm exec vitest run packages/agent-core
pnpm typecheck
pnpm test
pnpm build
```

The scripted provider in packages/agent-core/test/fixtures records model requests and supplies deterministic replies. agent.test.ts covers conversation order, IDs and events. budget.test.ts covers boundaries and cancellation with fake timers. recovery.test.ts covers corrected calls and repeated failures. The previous tool-round tests still enforce the original one-call behavior.

## Run the native tool playground

Use Bun 1.3.9, pnpm 11.25.0 and Node 22.18.0 from the workspace root. Start local Ollama with Qwen3 4B installed. The CLI reads the root .env through Bun. Existing environment variables take precedence.

```powershell
pnpm install --frozen-lockfile
if (!(Test-Path .env)) { Copy-Item .env.example .env }
ollama list
pnpm playground "What is 847 multiplied by 293?"
bun run playground "What is the current UTC time?"
pnpm playground "Count the words in: Autonomous agents are powerful"
pnpm playground "Use calculator to divide 100 by 0."
```

Check that OLLAMA_MODEL matches an installed tag. Use Ctrl+C to cancel. The output contains the proposed call and validated observation when present, the final answer and measured statistics. Avoid sensitive prompts since the terminal prints tool arguments. Tool selection and answer accuracy depend on the model. Compare the answer against the observation.

### Follow one round

1. `apps/playground/src/index.ts` reads the command line, registers three trusted functions and explicitly grants their capabilities. It creates a new collector per run and connects Ctrl+C to the shared signal.
2. `packages/agent-core/src/tool-round.ts` implements runToolRound. It copies trusted grants, asks the registry for permitted definitions, then calls infer with tools enabled. A direct answer ends the round. A batch fails before execution.
3. In `packages/llm/src`, types.ts defines ToolRequest, ToolResponse and ToolMessage. The gateway's generateWithTools uses the existing deadline and fails with TOOL_CALLING_UNSUPPORTED when the provider lacks this method. In providers/ollama.ts, encodeMessage translates assistant calls and tool observations. The adapter sends tools with think disabled and validates message.tool_calls. This differs from generateStructured, which uses format to constrain JSON content. Native calls are never parsed from free text.
4. In `packages/tools/src`, types.ts defines the generic Tool contract. registry.ts uses a Map, rejects duplicate names and requires at least one permission. prepare captures the matching input schema, callback and output schema in one closure. describeAvailable converts registered contracts into model-facing definitions without code or grants. Input JSON Schema is generated once during registration. Local Zod checks still apply, including refinements.
5. dispatcher.ts looks up the name and combines cancellation with a five-second default deadline. The prepared invoke function checks all grants before parsing unknown arguments, calls the trusted implementation and checks output. errors.ts maps failures to safe codes and messages. Tool latency includes validation and dispatch. Failures count as failed dispatch attempts even when the function never ran.
6. The coordinator appends the assistant call and a JSON observation with role tool. The second request omits tools. Another call is rejected. Cancellation prevents follow-up inference. Failed dispatches can be explained to the user without returning stack traces. There is no loop or persistent history.
7. In `packages/metrics/src`, collector.ts times each inference using performance.now and records tool success or failure independently. The first request includes definitions and the second includes conversation history. Generated calls consume output tokens. Local TypeScript execution consumes no inference tokens. The collector sums complete usage records only. Absent counts stay absent and partial totals carry usageComplete=false. Each inference has its own LLM_TIMEOUT_MS deadline. Wall time includes application and transport overhead.

The tools and metrics packages have no model provider dependency. Each package's index.ts exports its public API. Workspace package manifests select TypeScript source for Bun and compiled JavaScript for Node. Vitest uses source aliases so tests run before building. The new tsconfig files inherit strict settings and limit builds to src.

### Built-in contracts

| File under packages/tools/src/builtins | Grant | Rules |
| --- | --- | --- |
| calculator.ts | calculator:execute | Finite numbers and add, subtract, multiply or divide. Zero divisors fail validation. Overflow fails output validation. JavaScript floating-point precision applies. |
| current-datetime.ts | clock:read | Empty argument object. Returns a UTC ISO timestamp. |
| text-analyzer.ts | text:analyze | Up to 100,000 UTF-16 code units. Counts whitespace-delimited words, Unicode code points and lines. CRLF counts as one break. Empty text has zero lines and a trailing break adds an empty line. |

Only trusted code registers functions. The model cannot grant permissions. Timeout stops waiting and aborts the signal. Cancellation is cooperative and cannot forcibly stop synchronous JavaScript or a function that ignores its signal. The dispatcher is not a sandbox.

### Register a tool in trusted code

For a minimal example, import an existing implementation into a workspace package that depends on @research/tools. This runs directly without a model.

```ts
import { calculator, ToolDispatcher, ToolRegistry } from '@research/tools';

const registry = new ToolRegistry();
registry.register(calculator);
const dispatcher = new ToolDispatcher(registry);
const result = await dispatcher.execute(
  { name: 'calculator', arguments: { operation: 'multiply', a: 847, b: 293 } },
  { permissions: new Set(['calculator:execute']), signal: new AbortController().signal },
);
if (result.success) console.log(result.output);
else console.error(result.error.code);
```

For a new implementation, follow the typed calculator example. Declare a strict input object, a JSON-compatible output schema and a unique permission. Use Tool<typeof inputSchema, typeof outputSchema> for the function contract. Registration does not grant permission. Include an explicit grant in the host only after reviewing the implementation. Test invalid inputs and denied access before exposing the definition to a model.

### Verify without inference

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm exec vitest run packages/tools packages/metrics packages/agent-core packages/llm/test/tool-calling.test.ts
```

Read registry.test.ts for discovery, builtins.test.ts for counting and arithmetic, dispatcher.test.ts for authorization and cancellation, collector.test.ts for missing usage, tool-calling.test.ts for mocked Ollama messages and tool-round.test.ts for the one-call limit.

## Run the LLM example

From the repository root, install dependencies with `pnpm install --frozen-lockfile`. Start Ollama locally. If needed, run `ollama serve` in a separate terminal. Use `ollama list` to see installed models. If needed, run `ollama pull qwen3:4b`.

In PowerShell, create a local configuration once.

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

Edit the root `.env` file before running the example. Existing shell variables take precedence. Never commit local settings.

| Variable | Meaning |
| --- | --- |
| OLLAMA_BASE_URL | Trusted HTTP(S) server base address without /api/chat. Prompts go to this host. Keep it on loopback for local inference. |
| OLLAMA_MODEL | Exact model name and tag from ollama list. |
| LLM_TIMEOUT_MS | Positive integer milliseconds up to 2147483647. Increase for slow first loads. |

```powershell
pnpm llm:example "Explain vector embeddings in two sentences."
pnpm exec vitest run packages/llm
```

The example prints the model, question, answer and usage when both counts exist. It needs no Fastify process. Tests use fake providers and mocked Fetch. A connection error means you should check the service and URL. For MODEL_NOT_FOUND, compare the configured tag with the models on that server. The CLI exits with a failing status on errors.

## Structured output with Qwen3 4B

Set `OLLAMA_MODEL=qwen3:4b` and `LLM_TIMEOUT_MS=180000` in the root .env for the examples. Each command sends a fixed prompt and prints validated data, model, attempt count, token usage when available and elapsed time.

| Command | Example under packages/llm/examples | What to inspect |
| --- | --- | --- |
| `pnpm llm:sentiment` | sentiment.ts | Enum and confidence in [0, 1]. Confidence is self-reported. |
| `pnpm llm:extract` | extraction.ts | Missing facts can be null. |
| `pnpm llm:action` | action-selection.ts | One proposed action with a reason. Nothing executes. |
| `pnpm llm:decompose` | decomposition.ts | One to three nested task records. Nothing schedules them. |

The examples share `example-utils.ts`, which creates the gateway, times the request and prints the result or error. To try a new schema in the examples directory, use the public API directly.

```ts
import { z } from 'zod';
import { LLMGateway, OllamaProvider, loadConfig } from '../src/index.ts';

const config = loadConfig(process.env);
const gateway = new LLMGateway(new OllamaProvider(config), config.timeoutMs);
const schema = z.strictObject({ priority: z.enum(['low', 'high']) });
const result = await gateway.generateStructured(
  { messages: [{ role: 'user', content: 'Classify priority for a production outage.' }] },
  schema,
  { maxRetries: 1, thinking: false },
);
console.log(result.data.priority); // inferred as 'low' | 'high'
```

### Walk through the structured request

1. In `src/gateway.ts`, the generic S preserves the concrete Zod schema. The return type uses z.output<S> for the validated value. The caller does not need a duplicate interface or a cast.
2. `withDeadline` validates the message list and combines the caller's signal with a timer. The deadline starts once for the whole operation. The abort promise lets the caller stop waiting even if a provider ignores its signal. The finally block removes the listener and timer. Cancellation cannot forcibly stop arbitrary code or guarantee server-side termination.
3. `generateStructured` checks maxRetries and the optional provider method before inference. A text-only provider produces STRUCTURED_OUTPUT_UNSUPPORTED. Ordinary generate calls still make one attempt.
4. `toJsonSchema` in `src/structured.ts` converts the schema once using Zod 4. Use JSON-compatible strict objects, arrays, enums, strings, numbers, booleans and nullable fields. Unrepresentable types such as Date and arbitrary output transforms raise UNSUPPORTED_SCHEMA. Some refinements run only in Zod. Strict objects reject extra fields. Ordinary Zod objects may strip them.
5. The provider's `generateWithSchema` supplies format and think to `chat`. Structured requests disable thinking by default. Text requests omit both fields. The adapter validates the outer Ollama envelope. A malformed envelope is INVALID_RESPONSE.
6. `recordUsage` adds reported token counts before validating the generated content, so failed attempts count too. Missing counts leave usageComplete false. If no counts were supplied, usage is absent.
7. `parseStructured` parses message content into unknown, then calls safeParseAsync on the original schema. Broken JSON, including Markdown fences, produces INVALID_JSON. A value that breaks the contract produces SCHEMA_VALIDATION_ERROR. Valid data can still be factually wrong.
8. Only these two model-output errors trigger a corrective message. The gateway never echoes the bad output. The default is two retries, or three attempts total. Set maxRetries to 0, 1 or 2. No retries occur for transport failures, CANCELLED or TIMEOUT. Inspect LLMError.stats for recorded attempts and usage on failure.

Run `pnpm exec vitest run packages/llm/test/structured.test.ts packages/llm/test/structured-gateway.test.ts` to focus on schema conversion, validation, type inference, fake providers, retries and shared deadlines. The Ollama tests mock Fetch to verify request fields. Run `pnpm typecheck` for compile-time assertions and `pnpm test` for all runtime tests.

### Trace a generation through packages/llm

| File | Responsibility |
| --- | --- |
| examples/chat.ts | Loads configuration, supplies the provider to the gateway, sends one question and prints the result. |
| src/index.ts | Exports the library's public API. |
| src/types.ts | Defines messages, requests, responses, token counts and the provider contract. |
| src/config.ts | Validates settings with Zod at startup and reports invalid variable names. |
| src/gateway.ts | Rejects empty requests, combines caller cancellation with a per-request deadline and clears timers on every exit. |
| src/providers/ollama.ts | Posts non-streaming JSON to /api/chat, validates completed responses and converts provider fields to common names. |
| src/errors.ts | Gives failures stable codes so callers can handle them without matching prose. |
| test/config.test.ts | Checks valid, missing and malformed settings. |
| test/gateway.test.ts | Tests delegation, timers, aborts and error propagation without HTTP. |
| test/ollama.test.ts | Tests HTTP translation, usage, cancellation and malformed responses with mocked Fetch. |
| package.json | Declares the private package, compiled entry point and Zod dependency. |
| tsconfig.json | Builds only library source. The root configuration checks the example separately. |

Pass an AbortController's signal alongside messages and call abort() to cancel. Providers should honor that signal. Both methods buffer complete responses. Only structured generation retries invalid output. No streaming or conversation storage is included.

## Run locally

Use Node.js 22.18.0 and pnpm 11.25.0, the versions used for this setup. From the repository root run

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open http://127.0.0.1:3000/health or run this in another PowerShell window.

```powershell
Invoke-RestMethod http://127.0.0.1:3000/health
```

Expect HTTP 200 and JSON `{"status":"ok"}`. This proves the process can serve a request. It says nothing about external dependencies. The server binds to loopback for local development. Stop it with Ctrl+C before using the same port again.

## Verify and run compiled code

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm start
```

Development uses Node's watch mode and type stripping. Stripping skips type checking, so run the separate check even when the server starts. The build emits JavaScript and type declarations in each package's ignored `dist/` directory. Start runs the compiled API. Rebuild after edits.

## File guide

Read the API files in this order to trace a request.

| File | Responsibility |
| --- | --- |
| apps/api/src/server.ts | Creates the app, opens the socket, reports the address and signals startup errors with a failing exit code. |
| apps/api/src/app.ts | Builds a fresh Fastify instance and registers GET /health. Importing this module opens no sockets. |
| apps/api/test/health.test.ts | Injects a request through Fastify's routing and serialization, checks status, content type and body, then closes the app. |
| apps/api/package.json | Owns Fastify and the API development, start, build and check scripts. |
| apps/api/tsconfig.json | Compiles only API source so tests stay out of the deployment output. |
| packages/agent-core/src/index.ts | Exports the single-round coordinator. |
| packages/agent-core/package.json | Links the gateway, metrics and tools libraries. The API has no dependency on it. |
| packages/agent-core/tsconfig.json | Gives the library its own source and output directories. |

The workspace shares tooling while keeping runtime dependencies local to their owners.

| Root file | Responsibility |
| --- | --- |
| package.json | Pins pnpm, shares development tools and exposes commands for the workspace. |
| pnpm-workspace.yaml | Discovers runnable applications under apps and reusable libraries under packages. |
| pnpm-lock.yaml | Records resolved dependencies for repeatable installs. Let pnpm maintain it. |
| tsconfig.base.json | Shares strict checks, including possibly missing indexed values and precise optional properties. NodeNext follows Node module semantics. TypeScript rewrites relative .ts imports to .js for compiled execution. |
| tsconfig.json | Checks tests, examples and Vitest configuration without emitting them. |
| .env.example | Provides sample local Ollama settings for the CLI. |
| vitest.config.ts | Runs Node tests from both workspace trees and excludes compiled output by selecting only test source paths. |
| .gitignore | Excludes installed dependencies, build output, coverage and local environment files. |
| README.md | Provides setup, verification and this reading guide. |
| AGENTS.md | Records scope and engineering expectations for contributors and coding agents. |

For an exercise, predict which assertion would fail if the health handler returned a plain string. Compare the response content type and parsed body in the test.
