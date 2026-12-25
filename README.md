# Autonomous research agent

Milestone 2 adds a text generation library and command-line example. Fastify still exposes only the health check. Agent core remains empty. Development checks run without Ollama.

## Run the LLM example

From the repository root, install dependencies with `pnpm install --frozen-lockfile`. Start Ollama locally. If needed, run `ollama serve` in a separate terminal. Use `ollama list` to see installed models. If you need an example model, run `ollama pull llama3.2:3b`.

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

Pass an AbortController's signal alongside messages and call abort() to cancel. Providers must honor that signal. Cancellation stops client-side work but cannot guarantee that the server immediately stops inference. The gateway distinguishes CANCELLED from TIMEOUT. It makes one attempt and buffers a complete text response. No streaming, automatic retry or conversation storage is included.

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
| packages/agent-core/src/index.ts | Exports nothing yet. The package boundary leaves runtime design open and keeps HTTP concerns separate. |
| packages/agent-core/package.json | Defines the private library, its compiled entry point and build/check scripts. The API has no dependency on it yet. |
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
