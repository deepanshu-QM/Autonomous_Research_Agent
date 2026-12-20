# Autonomous research agent

This first milestone provides a local HTTP service and an empty TypeScript library. No model, database, UI, or agent loop is required or implemented.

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
| tsconfig.json | Checks tests and Vitest configuration without emitting them. |
| vitest.config.ts | Runs Node tests from both workspace trees and excludes compiled output by selecting only test source paths. |
| .gitignore | Excludes installed dependencies, build output, coverage and local environment files. |
| README.md | Provides setup, verification and this reading guide. |
| AGENTS.md | Records scope and engineering expectations for contributors and coding agents. |

For an exercise, predict which assertion would fail if the health handler returned a plain string. Compare the response content type and parsed body in the test.
