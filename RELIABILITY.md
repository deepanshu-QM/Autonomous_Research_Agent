# Milestone 12 engineering guide

## Read the code in execution order

Paths below are relative to the repository. The engine stays independent of SQL and model transport. The application chooses when to install a managed reliability scope.

| File or group | Responsibility |
| --- | --- |
| package.json, pnpm-lock.yaml, vitest.config.ts, .env.example | Add the reliability command, pin dependencies, resolve workspace source in tests and document opt-in configuration. |
| packages/reliability/package.json and tsconfig.json | Define the workspace exports, telemetry dependencies and strict build. The package.json files for apps/api, apps/playground, agent-core, database, evaluation, llm and tools declare their workspace dependencies. |
| packages/reliability/src/index.ts, schemas.ts, config.ts | Export the API, validate settings and event contracts with Zod, and convert environment strings to typed settings. |
| faults.ts | Classify bounded cause chains, HTTP status, Retry-After and SQLSTATE. Keep original errors available internally. Emit only safe categories. |
| runtime.ts | Bind policy to asynchronous work. run owns cancellation, observe creates spans, operation gates work, admitInference checks capacity before charging, retrySafe owns retries and shutdown drains the runtime. |
| deadline.ts, fallback.ts | Compose parent and child limits and reject late results. Check approved local alternatives against requested capabilities before switching. |
| health.ts, telemetry.ts | Time independent dependency probes and combine required checks. Correlate Pino events with OpenTelemetry spans through asynchronous context. |
| packages/metrics/src/reliability.ts and index.ts | Collect and export per-operation counters and percentiles over the latest 1024 observations. Rates with no denominator are null. |
| packages/agent-core/src/context/runtime.ts | Keep inference attempts, fallback and optional summary degradation inside the objective budget. |
| agent-core/src/agent.ts, orchestration/budget.ts, orchestration/orchestrator.ts, orchestration/schemas.ts | Stop on permission denial, distinguish deadlines from cancellation, instrument task and revision work and expose degraded results. |
| agent-core/src/persistence/state.ts and checkpoints.ts | Preserve admission failure codes and release ownership on controlled interruption. Existing version checks still reject stale writes. |
| packages/llm/src/errors.ts, providers/ollama.ts, gateway.ts, embeddings.ts | Carry sanitized fault metadata, surface HTTP status and retry hints, and gate provider and embedding requests. |
| packages/tools/src/dispatcher.ts and errors.ts | Gate validated calls, propagate cancellation and report rejection through typed tool errors. |
| packages/database/src/client.ts and reliable.ts | Bound SQL statement and lock waits. Apply separate retry rules for reads and writes. |
| database/src/repository.ts, memory-repository.ts, evaluation-repository.ts | Protect run, memory and evaluation persistence at repository boundaries. Keep inference outside transactions. |
| packages/evaluation/src/runner.ts and statistics.ts | Apply trial limits and spans and account for retry configuration in comparisons. |
| apps/playground/src/agent.ts, orchestrate.ts, durable.ts and evaluate.ts | Install runtime scopes for individual agents, objectives, durable recovery and evaluation. The durable demo can intentionally exit before T2. |
| playground/src/reliability.ts, fixtures/faults.ts and reliability-benchmark.ts | Dispatch CLI scenarios, inject controlled faults and compare local Qwen trials. Keep injection outside production execution. |
| apps/api/src/app.ts and server.ts | Separate injectable health routes from dependency setup, startup and shutdown. |
| packages/reliability/test/core.test.ts, packages/agent-core/test/reliability.test.ts, packages/llm/test/ollama.test.ts, apps/api/test/readiness.test.ts | Test policy primitives, budget and recovery integration, HTTP retry metadata and readiness status. |

## Trace the algorithms

Line numbers refer to packages/reliability/src at this milestone. Braces close the preceding scope.

### [RetryManager](packages/reliability/src/retry.ts)

- 1–4 import async context, cancellable sleep, schemas and classification. 5–9 define injectable time, sleep and randomness. 10–14 supply the real implementations.
- 15 marks the asynchronous owner. 16 types the retry notification. 17–24 parse policy once per manager.
- 25–30 accept context, an attempt function, an optional observer and a narrower eligibility check. 31 validates input. 32 reads policy. 33 requires safe work or an externally enforced idempotency key. A key alone cannot make an external service idempotent.
- 34 caps nested or unsafe work at one attempt. 35 propagates ownership. 36 starts counting at one. 37 checks cancellation. 38 rejects an expired deadline.
- 39–40 await the operation. 41 rechecks cancellation. 42 discards a late result. 43 returns a timely result.
- 44–45 prioritize cancellation on failure. 46 classifies the cause. 47–48 rethrow if vetoed, out of attempts, unrecoverable or ambiguous.
- 49–52 cap the fixed or doubling delay. With defaults the first two ceilings are 150 and 300 ms. 53–56 sample an integer from zero through the ceiling with full jitter and respect the provider's minimum wait.
- 57 stops when the wait exceeds policy or consumes all remaining time. 58 announces a retry. 59 sleeps with cancellation. 60–64 return control to the bounded attempt loop or its caller.

### [CircuitBreaker](packages/reliability/src/circuit.ts)

- 1–3 import policy and faults and declare the breaker. 4 stores failure timestamps. 5 tracks opening time. 6 counts probes. 7 tracks generations so stale completions cannot change newer state. 8 starts closed.
- 9–16 validate settings and inject time and transition reporting. 17–19 expose current state.
- 20–21 set the new state. 22 invalidates older calls. 23 resets probes. 24 clears the old failure window. 25 timestamps opening. 26–31 isolate diagnostic failures.
- 32–33 begin a guarded operation. 34–35 reject during cooldown. 36–37 let the next request start recovery. 38 recognizes half-open state. 39 rejects excess probes. 40 reserves a probe. 41 remembers its generation.
- 42–43 run the dependency. 44 closes on a successful last outstanding probe in the same generation. 45 returns the value.
- 46–47 count only current-generation outages. 48 reads time. 49 drops expired failures. 50 records this one. 51–52 open on a failed probe or threshold breach. 53 rethrows. 54–58 release a probe only if its generation is still active.

### [TokenBucket and Admission](packages/reliability/src/admission.ts)

- 1–4 import settings, errors and deadline types and declare the bucket. 5 stores fractional credit. 6 remembers the last refill. 7–11 accept burst size, credits per second and clock. 12–13 reject invalid parameters. 14 fills the bucket. 15–16 anchor time.
- 17–18 start a request and clamp backward clock jumps. 19 converts elapsed milliseconds to seconds, adds earned credit and caps it at capacity. 20 advances the refill timestamp.
- 21 rounds the missing credit's wait up to milliseconds. At four credits per second, a half credit needs 125 ms. No credit is spent on refusal. 22 consumes one available credit. 23–25 return zero for immediate admission.
- 26–40 define the FIFO and active count. 41–45 stop and reject waiters. 46–57 drain while slots exist or schedule a refill wakeup. 58–66 enforce deadline, fairness, capacity and bounded waiting. 67–95 remove cancelled or expired waiters and clean listeners. 97–107 recheck admission and release the slot even when work throws.

## Observations from local verification

The default suite passed 298 tests. All six opt-in PostgreSQL tests passed separately. Typecheck and build passed. The health probes reached PostgreSQL, Qwen and the embedding model. A separate process exited before T2, then resumed after lease expiry. The database showed completed, T1 = 5, T2 = 10 and released ownership.

The demo recovered a temporary 503 on attempt two. An authentication failure stopped after one attempt. The breaker went closed -> open -> half-open -> closed. During console tracing a server fault on an inference operation appeared under trace `8cf24ac490a34ca69227c06a1e1cb1c8`. Child span `e47666290fd7e0b0` referenced parent `91e402208ee22664`. Each run generates new identifiers. A live OTLP collector was not tested.

The final Qwen3 4B benchmark used arithmetic-001, scripted planning and review, and a real structured model answer. The fixture injected a server error before contacting Ollama.

| Case | Result | Elapsed ms | Attempts | Live calls | Input / output tokens |
| --- | --- | ---: | ---: | ---: | ---: |
| Clean | 60 | 13146.22 | 1 | 1 | 216 / 8 |
| Fault without retry | Expected failure | 17.35 | 1 | 0 | No inference |
| Fault with retry | 60 | 2234.59 | 2 | 1 | 216 / 8 |

One of one retried requests recovered. The fail-fast case failed completion and numeric scoring as expected. No retry means the recovery metric is undefined. Recovery cost one extra attempt and 224 real tokens compared with stopping immediately. Across the three trials Ollama reported 448 tokens. CPU and memory usage were not sampled. A single observation per case cannot establish throughput, steady-state latency or a production recovery probability.

## Five exercises

1. Inject a clock into RetryManager and prove a Retry-After equal to remaining time prevents a second call.
2. Resolve an old probe after a newer outage and verify the breaker stays open.
3. Cancel the middle waiter in a three-request queue and assert FIFO order for the survivors.
4. Give an approved fallback too small a context window and prove it receives no request.
5. Repeat each benchmark case ten times after a warm-up. Compare median latency and recovery counts while preserving missing usage as unknown.
