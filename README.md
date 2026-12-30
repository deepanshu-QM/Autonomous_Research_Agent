# Autonomous research agent

## Milestone 9 · Context engineering

A prompt describes the task. Context assembly decides what the model sees on this particular call. A task can require a small set of facts from a much larger execution record. The context layer builds a temporary request, leaving the authoritative evidence, assistant calls and tool outputs in the original history.

### Run the experiments

Use the repository root, Bun and pnpm. Only the live benchmark needs Ollama. The restoration demo uses the PostgreSQL setup in the next section. Apply the migration before running durable objectives from an older installation.

```powershell
pnpm context --scenario small
pnpm context --scenario long-history
pnpm context --scenario large-observation
pnpm context --scenario overflow
pnpm context --scenario priority
pnpm context --scenario dependencies
pnpm context --scenario summary
pnpm context:benchmark
pnpm context:benchmark --live
pnpm durable migrate
pnpm context --scenario restore
# Use the UUID printed by the previous command in a second process.
pnpm context --scenario restore <run-id>
pnpm exec vitest run packages/agent-core/test/context.test.ts
pnpm typecheck
pnpm test
pnpm build
```

Use the dedicated PostgreSQL test settings below for `pnpm test:postgres`. The summary integration case forces an interruption after T1, resumes T2 and compares the old messages and summary before and after recovery.

### Configuration and limits

| Root .env setting | Default | Meaning |
| --- | ---: | --- |
| OLLAMA_MODEL | qwen3:4b in .env.example | Model used by live playgrounds |
| CONTEXT_WINDOW | 4096 | Requested Ollama num_ctx and runtime window |
| CONTEXT_MAX_GENERATION | 512 | Ollama num_predict for one response |
| CONTEXT_RESERVED_OUTPUT | 512 | Output allowance, at least the generation cap |
| CONTEXT_MARGIN | 256 | Additional room for provider formatting |
| CONTEXT_SUMMARY | off | off, extract or model |

A 4,096-token window with a 512-token reserve and 256-token margin gives 3,328 input tokens. The estimate includes framing, arguments, results, tool descriptions, JSON schemas and a default 48-token overhead. A separate ObjectiveBudget tracks consumption over the life of the objective. Actual usage is absent when the provider omits it. Missing usage never becomes a made-up token count.

The fallback uses serialized UTF-8 byte length plus framing. This is deliberately conservative, can substantially overestimate and cannot guarantee an exact fit for every template. To use a compatible local tokenizer, set profile.strategy to model and supply `context.counter = tokenCounter(profile, { model, encode, render })`. The model identifier must match. The caller supplies the actual model encoder and chat template including schema rendering. No GPT-2 approximation, tokenizer download or extra service is used. Configuring num_ctx requests a size from Ollama. Check the loaded model with `ollama ps`.

### Strategy choices and safety

- Full history rejects oversize requests. Sliding retains recent optional groups. Priority ranks by mandatory/high/medium/low, direct dependency, task relevance, source and recency. The original order is restored after selection. Keeping the latest messages alone can hide an early fact.
- Compressed mode removes duplicate optional history, filters ancillary preview/debugLog text and chooses items within capacity. Optional content has an omission list. Oversized unknown required fields or errors cause a safe overflow when they cannot fit. Complete assistant calls and their results stay together, including IDs and ordering.
- The objective and task envelope are mandatory. The envelope contains the active revision number, requirements, verified direct dependency projections, allowed tools, remaining resources and previous failure. Evaluation keeps current tool arguments and outputs. Replanning uses the graph, verified result projections and failure reasons. Final synthesis reads verified scheduler results directly and performs no inference.
- Extraction is deterministic. Model mode within orchestration asks for source indices using a Zod schema, then copies bounded excerpts from those records. It uses the same cancellation signal and objective ledger, reserves a call for the main request and cannot recursively summarize. The summary is accepted only if smaller than its sources and admitted by selection. A summary can still cost more tokens than simply dropping everything optional. Reusing a saved summary is scoped to its original attempt.
- System instructions are separate from quoted data. Summaries never become system messages. Context projections exclude credentials, leases and raw database rows. A pattern check blocks common credential formats. It cannot recognize every secret or defeat all prompt injection. Keep confidential information out of model-facing fields. The dispatcher still checks application grants.
- Original history remains in PostgreSQL. Additive migration 0001 creates context_summaries with a run FK, scope, version, time, model, references and derived JSON. A scope identifies the run and logical attempt. Snapshots predating these fields load with empty arrays. A cached response replays without another inference.

### Measured benchmark

The fixed cedar-json-v2 fixture places the code CEDAR-714 before eight distractors. Each live strategy receives the same JSON output schema, model and output cap. Success is an exact code match. Retention checks whether the assembled messages contain the code. The fixture explicitly labels the relevant item high priority. Offline runs show estimates and retention only. Use the live command to measure success and actual token usage.

Single sequential Qwen3 4B run, with no competing Ollama benchmark requests. Times include assembly and inference. Model warm-up, prompt caching and sampling affect results.

| Strategy | Input estimate | Reported input | Reported output | Time | Fact retained | Correct |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| Full | 2457 | 381 | 15 | 2.54 s | yes | yes |
| Sliding | 970 | 128 | 10 | 1.68 s | no | no |
| Priority | 833 | 115 | 15 | 2.37 s | yes | yes |
| Compressed with extractive summary | 1238 | 201 | 17 | 2.82 s | yes | yes |

Priority saved 266 reported input tokens here. The summary preserved more background and increased cost compared with priority alone. One synthetic recall example does not predict quality for general research tasks. The initial free-text experiment hit generation limits. The published comparison uses constrained JSON for all four strategies.

In a separate full orchestrator run, local Qwen3 4B returned 5 for 2 + 3 after four rejected responses of 512 tokens each, two retries and two plan revisions. The calculator executed once. Ollama reported 3,541 input and 2,907 output tokens across ten calls in 529.5 seconds of end-to-end time. The first planning request was estimated at 2,534 input tokens and actually used 364. This illustrates both conservative overestimation and the cost of unsuccessful generation. An output limit failure is distinct from an input context overflow.

### File guide and assembly walkthrough

The new engine modules live in packages/agent-core/src/context. Read them in the following order.

| File | Responsibility |
| --- | --- |
| schemas.ts, types.ts | Zod shapes and inferred contracts for requests, profiles, items, results and measurements. |
| model-profile.ts, budget-manager.ts | Parse environment values and reserve generation capacity before each call. |
| token-counter.ts | Count text and whole rendered requests using the configured strategy. |
| builder.ts | Create ordered groups with stable IDs and tool operation references. |
| evidence.ts | Require completed scheduler output, select relevant evidence and attach verified task facts to summaries. |
| validator.ts, errors.ts | Enforce message protocol, priorities, dependency presence, sensitive data checks and typed failures. |
| observation-filter.ts, compressor.ts | Filter optional text on a copy and record changed item IDs. |
| selector.ts | Choose the highest-ranked fitting groups with stable tie-breaking. |
| summarizer.ts | Extract traceable history, optionally using model-selected indices, and render an untrusted derived item. |
| assembler.ts | Coordinate one bounded pass and one optional summary admission. |
| runtime.ts | Connect assembly to tool and structured calls, cancellation, metrics, shared budgets and restored summaries. |
| index.ts and agent-core/src/index.ts | Export the public context API. |

Read `assembler.ts` with this guide.

| Lines | Operation |
| --- | --- |
| 11–15 | Select the counter and validate configuration. |
| 17–23 | Check cancellation, start timing and validate the candidate request. |
| 24–27 | Calculate the input allowance and validate original groups before any removal. |
| 28–31 | Count messages plus schemas and record the unoptimized estimate. |
| 32–36 | Filter observations and run selection with the capacity predicate. |
| 37–44 | Initialize per-call metrics without inventing actual usage. |
| 45–50 | Find omitted history, exclude retained duplicates and guard against summarizing an existing summary. |
| 51–58 | Optionally summarize once, recheck cancellation, measure cost and construct a derived message. |
| 59–69 | Require a reduction, insert after the objective, select again and keep only an admitted summary. |
| 70–77 | Record selected and omitted IDs, new estimate, after/before ratio, input utilization and timing. |
| 78–82 | Reject oversize context with required capacity, available capacity and metrics. |
| 83–86 | Validate the final ordered groups and flatten only at the provider boundary. |
| 89–94 | Record reported usage and signed error, calculated as estimate minus reported input. |

Other changed files are grouped by integration point.

- agent.ts, types.ts, tool-round.ts, planning/planner.ts and planning/schemas.ts connect standalone engine entry points and expose measurements or context errors.
- orchestration/context-builder.ts, evaluator.ts, replanning.ts, synthesis.ts, orchestrator.ts and schemas.ts project evidence, bind the runtime to one objective and persist context metrics. Structured engine calls disable hidden gateway retries so corrections pass through assembly.
- persistence/replay.ts, state.ts and checkpoints.ts restore summaries, verify references and preserve old records. database/src/schema.ts, repository.ts and drizzle/ define the new table and transaction.
- llm/src/errors.ts and providers/ollama.ts add context failures and apply the configured provider limits. The low-level LLM API remains usable independently of the engine.
- apps/playground/src/index.ts, agent.ts, plan.ts, orchestrate.ts and durable.ts wire the profile. context.ts provides scenarios. context-benchmark.ts compares the fixed fixture. Root package.json exposes both commands, .env.example lists the settings and AGENTS.md records the engineering boundaries.
- agent-core/test/context.test.ts checks the pipeline. budget.test.ts and planning/planner.test.ts allow asynchronous preparation to finish before aborting an in-flight request. database/test/postgres.test.ts verifies durable summary recovery.

## Milestone 8 · Durable objectives

The original `pnpm orchestrate` command still runs in memory. Use `pnpm durable` to keep execution history across application restarts. This is operational state for one objective. It does not create long-term conversational memory or a public API.

### Local setup

Use pnpm, Bun, Docker Desktop with Linux containers, and PostgreSQL 17 via Compose. Keep the existing root .env if present. For a new installation copy .env.example, fill POSTGRES_PASSWORD with a unique random value of at least 16 characters and keep this file private. For an existing installation add the missing POSTGRES_* keys from the example. Use the same credentials as the initialized volume. Changing .env alone does not rotate a database password. The default port is 55432 on loopback only.

```powershell
pnpm install --frozen-lockfile
if (!(Test-Path .env)) { Copy-Item .env.example .env }
# Set POSTGRES_PASSWORD before the first start.
docker compose up -d --wait postgres
pnpm durable health
pnpm durable migrate
pnpm durable demo
pnpm durable list
```

The named agent_data volume survives container restarts. Use `docker compose stop postgres` to stop the database. Removing the volume destroys its contents. Use `pnpm --filter @research/database generate` after changing the Drizzle schema, review the generated SQL, then migrate. No automatic schema push runs on application startup.

### CLI and recovery lab

```powershell
pnpm durable start "Use calculator to add 2 and 3"
pnpm durable create "Count the words in Birds fly high"
pnpm durable list
pnpm durable inspect <run-id>
pnpm durable resume <run-id>
pnpm durable cancel <run-id>
```

Replace angle-bracket placeholders with the printed UUID. Start creates and executes. Create queues a pending objective. Both start the deadline at creation. Live runs need Ollama and the model configured in .env. Ctrl+C requests cancellation of a running command. The cancel command requires an unowned pending or interrupted run. Normal exits close the pool. Inspect includes raw prompts, arguments, observations and answers. Protect database access and avoid putting credentials into objectives.

For a reproducible process crash without Ollama, run the following commands in order.

```powershell
pnpm durable demo-crash
# Save the printed run ID. Intentional process exit 86 occurs after T1 commits.
Start-Sleep -Seconds 125
pnpm durable list
# Wait until this run shows interrupted. Repeat list if it still shows running.
pnpm durable resume-demo <run-id>
pnpm durable inspect <run-id>
```

Expect T1 = 5 and T2 = 10. Only T2 should be scheduled in the second process. The PostgreSQL clock controls lease expiry. A VM clock jump or pause can make a host sleep inaccurate. An early claim is rejected. Resume before the original 15-minute objective deadline. The scripted provider uses real calculator dispatch. The script is restricted to the demonstration objective. The live provider uses `resume`. No automatic background recovery worker runs.

### What survives a crash

1. CheckpointManager.create writes a pending run with snapshot format 1, fixed limits, an absolute deadline and checkpoint sequence zero.
2. A conditional database update claims one objective for a random owner. The lease lasts 120 seconds and renews every 40 seconds. An expired running row reads as interrupted. Each write checks the owner, unexpired lease and expected version, then advances the version. A stale process cannot overwrite a takeover.
3. The engine validates the plan and checkpoints the scheduler. Every logical task attempt gets a stable run/ordinal key. The model never selects that key or a grant.
4. Inference admission saves a charge before the call. An interrupted request still consumes an allowance. Unknown usage remains absent. Tool intent and its charge commit before dispatch. No SQL transaction waits for a model or tool.
5. A transaction records the current recovery image, relational rows, event sequence and, at safe boundaries, a checkpoint. These boundaries include plan validation, attempt start, completion, retry, replanning, revision acceptance and termination.
6. Resume checks the latest valid checkpoint against the newer transactional head. The head includes the complete post-checkpoint history. Recovery reconstructs the scheduler using current grants, restores completed results in dependency order, and replays the recorded prefix of an interrupted ReAct attempt. Recorded replies and confirmed observations incur no second inference or dispatch.
7. Downtime counts toward the deadline. Incomplete attempts retain their original keys. The current lease and actor determine write authority. A corrupt or inconsistent recovery image requires investigation instead of rolling back past a potentially executed operation.

| Recorded operation | Handling |
| --- | --- |
| Confirmed | Reuse the observation, including a recorded error. |
| Pending and retrySafe | Retry within the remaining budget. |
| Pending and externallyIdempotent | Reuse the original operation key for the same call. The external service must actually enforce that contract. |
| Pending without a trusted replay contract | Stop in recovery_required. |
| Uncertain external outcome or changed replay contract | Require manual reconciliation. |

**Why exactly-once is difficult.** An external service can accept an operation immediately before the process dies. PostgreSQL cannot atomically commit that external effect together with a local success row. Check the external service by operation key before resolving ambiguity. There is deliberately no force-replay command. Only arithmetic, clock reads and text analysis are registered.

Lifecycle states are pending, running, interrupted, completed, partially_completed, failed, cancelled, budget_exhausted and recovery_required. A budget-exhausted run can still contain useful partial results. The durable status and the original orchestrator result are both available in inspect.

### Source map

| Location | Responsibility |
| --- | --- |
| compose.yaml and .env.example | Loopback PostgreSQL, named volume, readiness probe and configuration template. |
| packages/database/src/client.ts | Validated settings, postgres.js pool, Drizzle migration runner, health and shutdown. |
| packages/database/src/schema.ts and drizzle/ | Nine relational tables, constraints, migration SQL and metadata. |
| packages/database/src/repository.ts | Atomic claims, lease renewal, optimistic concurrency, relational projections and checkpoint inserts. |
| packages/agent-core/src/persistence/repository.ts and memory.ts | Storage contract and deterministic implementation without SQL. |
| persistence/state.ts and checkpoints.ts | Snapshot validation, scheduler restoration, ownership, history checks and terminal states. |
| persistence/replay.ts | Recorded ReAct replies, tool intents, stable operation keys and observation reuse. |
| orchestration/orchestrator.ts and budget.ts | Optional durable session, shared limits and recovery boundaries. |
| packages/tools/src | Trusted replay metadata and operation keys passed through the dispatcher. |
| apps/playground/src/durable.ts and scenario.ts | CLI composition, isolated fault injection and shared scripted provider. |

The local design favors inspectability over storage efficiency. It stores complete JSONB images alongside relational projections and rewrites projections on saves. Bound objective sizes and protect the volume. There is no retention job, distributed worker, external reconciliation service or backup automation. A charged unconfirmed dispatch appears as an unsuccessful metric with zero recorded duration. Consult the operation status to distinguish that reservation from a confirmed failure.

### Verification

```powershell
pnpm typecheck
pnpm test
pnpm build
# Create a separate test database once with the default development user.
docker compose exec -T postgres createdb -U agent research_agent_test
$env:POSTGRES_DB = 'research_agent_test'
$env:RUN_POSTGRES_TESTS = '1'
pnpm test:postgres
Remove-Item Env:RUN_POSTGRES_TESTS
Remove-Item Env:POSTGRES_DB
```

The default tests use MemoryRepository and scripted inference. The opt-in PostgreSQL suite requires a database ending in _test and creates isolated runs for ownership, rollback and restart tests. Test records stay in that database for inspection.

## Run an objective

Use Bun and pnpm from the repository root. Install dependencies and configure Ollama as shown in the next section. The live command uses the root .env settings. For slow local inference, set LLM_TIMEOUT_MS=300000. Ctrl+C requests cancellation.

```powershell
pnpm orchestrate "Make two tasks. Use calculator to add 2 and 3, then use calculator to double the first result."
pnpm orchestrate --scenario success
pnpm orchestrate --scenario retry
pnpm orchestrate --scenario replan
pnpm orchestrate --scenario partial
pnpm orchestrate --scenario budget
pnpm exec vitest run packages/agent-core/test/orchestration.test.ts
pnpm typecheck
pnpm test
pnpm build
```

The five scenarios use scripted inference with real tools. Partial and budget intentionally return exit code 1. Cancellation returns 130. The CLI prints task answers and aggregate metrics. Avoid sensitive objectives because observations, errors and generated text can appear in traces.

| Scenario | Outcome | Inferences | Tools |
| --- | --- | ---: | ---: |
| success | T1 produces 5, T2 reads it and produces 10 | 7 | 2 |
| retry | Missing evidence, then one successful retry | 8 | 2 |
| replan | One accepted revision, T1 preserved | 9 | 2 |
| partial | T1 only, recovery exhausted | 5 | 1 |
| budget | T1 only, inference cap reached | 4 | 1 |

The following condensed trace shows why T1 runs only once.

```text
objective.started -> plan.generated -> plan.validated
T1 task.scheduled -> task.started -> evaluation.completed success -> task.completed
T2 task.scheduled -> task.started -> evaluation.completed failure -> task.failed
   Missing successful observation for calculator
T2 replanning.started -> plan.revised
T2 task.scheduled -> task.started -> evaluation.completed success -> task.completed
objective.completed
T1: 5
T2: 10
```

### Application configuration

```ts
import { AgentOrchestrator } from '@research/agent-core';

// Use the gateway and dispatcher constructed in apps/playground/src/orchestrate.ts.
const orchestrator = new AgentOrchestrator({
  gateway, dispatcher, permissions: new Set(['calculator:execute']),
  config: {
    maxPlanningCalls: 4, maxLLMCalls: 30, maxToolCalls: 20,
    maxTaskAttempts: 16, attemptsPerTask: 2, maxRevisions: 2,
    maxTokens: 50_000, maxDurationMs: 900_000,
  },
  onEvent: event => console.log(event.type, event.taskId),
});
const result = await orchestrator.run('Compute 7 times 8', AbortSignal.timeout(300_000));
console.log(result.status, result.answer, result.terminationReason);
```

These are the default limits. Planning calls include initial generation, validation retries and revisions. Each accepted revision resets the local attempt counter for unfinished work. The objective counters and deadline never reset. The planner retains its three-attempt limit and the inner agent retains its iteration and consecutive failure limits. The planner and gateway can time out earlier than the objective. Cancellation is cooperative. An abort cannot forcibly interrupt arbitrary synchronous JavaScript.

### Architecture and file guide

The implementation lives in packages/agent-core/src/orchestration. Start with the public AgentOrchestrator.run method. Each invocation creates fresh state so reusing an instance never shares completed results.

| File | What to study |
| --- | --- |
| schemas.ts | Strict Zod contracts for configuration, attempts, evaluations, decisions, revisions, events and final results. |
| types.ts | TypeScript derives the equivalent types through z.infer. |
| budget.ts | ObjectiveBudget.check enforces the deadline and caller cancellation. infer admits one call, records provider usage even on structured validation errors, and timed tracks phase durations. |
| context-builder.ts | TaskContextBuilder.build fetches direct completed parents only and includes expected outcome, task scope, remaining budget and prior failure. |
| evaluator.ts | TaskEvaluator.evaluate rejects missing evidence, terminal tool errors and contradictory plain numeric calculator answers. Structured review checks semantics and, on the last task, objective coverage. |
| recovery-policy.ts | RecoveryPolicy.decide picks retry, replan or stop from trusted limits and replay safety. |
| replanning.ts | revise merges new work with the fixed completed subgraph, validates the entire DAG and restores trusted outputs in topological order. |
| synthesis.ts | synthesize assembles accepted answers in scheduler order without another inference. |
| orchestrator.ts | Coordinates the components, stores attempts and revision history, and emits cloned events. |
| index.ts and ../index.ts | Export the public contracts and orchestrator through @research/agent-core. |
| ../types.ts and ../agent.ts | Optional task scope filters discovery and dispatch. A shared set prevents repeating unsafe tools within or across ReAct runs. |
| ../../test/orchestration.test.ts | Scripted provider exercises the real gateway, dispatcher, scheduler and orchestrator. |

In packages/tools/src, types.ts defines optional retrySafe metadata and registry.ts captures the trusted value during registration. The builtins/calculator.ts, current-datetime.ts and text-analyzer.ts tools each opt in. A clock read is safe to repeat even though its value can change. Unmarked tools may run once per tool name per objective. The CLI in apps/playground/src/orchestrate.ts wires trusted grants and selects a live or scripted provider. The live orchestration CLI caps each model reply at 512 generated tokens to bound long CPU generations. Long plans can hit this limit. packages/llm/src/providers/ollama.ts translates the optional cap into num_predict and rejects a length-truncated reply. packages/llm/src/gateway.ts carries its reported usage through structured generation errors. packages/llm/test/ollama.test.ts verifies both behaviors. Root package.json adds the Bun command. AGENTS.md records the new scope and safety rules.

### Reading the orchestration loop

In orchestrator.ts, emit saves a timestamp and isolates listeners. finish cancels unfinished descendants before their parents, derives the terminal status from the scheduler, and validates the result. execute checks resources, builds context, creates a scoped Agent, records actual observations and asks the evaluator for a decision.

| Lines | Operation |
| --- | --- |
| 172–188 | Check the budget and generate a plan only if recovery did not restore one. |
| 190–213 | Resume pending replanning, validate a candidate and checkpoint the accepted revision. |
| 214–222 | Select the next ready task and recover the correct attempt number. |
| 223–232 | Execute, evaluate and checkpoint a successful result. |
| 233–247 | Determine whether replay is safe, check remaining resources and checkpoint the retry. |
| 248–258 | Block dependents after permanent failure and either stop or save a pending revision. |
| 259–264 | Check ownership, handle interruption and clear the deadline. |

### Guarantees and limits

- The model cannot increase grants or budgets. A task can only narrow available tools. Structured output validates shape. Tool observations are still untrusted data.
- Revisions must preserve unfinished IDs, expected outcomes, prior dependencies and required capabilities. They may add helper tasks within existing graph limits. Permanent failure stops the objective, including other independent pending branches.
- taskFailures counts failed evaluations, including recovered attempts. replans counts requests. revisions stores accepted changes only. Phase durations include their nested calls, so avoid adding inference latency twice.
- llm.usageComplete indicates whether every call provided usage. Missing totals remain absent. A response can cross the token threshold before usage is available. Budget checks prevent further work once the threshold is reached.
- The last review checks coverage using earlier results. Semantic judgments can still be wrong. A completed run means all scheduled tasks passed these checks. Use domain-specific deterministic validators for stronger guarantees. No database, persistent resume, parallel workers or unrestricted tools are included.

## Generate a plan with Qwen3 4B

Use Bun 1.3.9, pnpm 11.25.0 and Node 22.18.0 from the repository root. Start Ollama and check that the root .env names an installed model. Use `ollama pull qwen3:4b` if needed.

```powershell
pnpm install --frozen-lockfile
if (!(Test-Path .env)) { Copy-Item .env.example .env }
ollama list
pnpm plan "Compare the word counts of 'Birds fly high' and 'Fish swim in deep water'. Determine their combined count and average count. Keep each task brief."
bun run plan "Plan exactly three tasks. Count words in A (red blue) and B (green yellow orange) independently using text_analyzer, then add those counts using calculator. Use T1 T2 T3. Keep fields brief."
```

The CLI prints the model proposal, validation outcome, timing and token data. On success it prints prerequisite edges and one valid order. It then simulates success and failure on separate scheduler instances. No tools run. Ctrl+C cancels planning. Avoid sensitive objectives since the CLI prints the objective and generated data.

### How to read the graph

```text
[root] -> T1 Count words in A
[root] -> T2 Count words in B
T1, T2 -> T3 Add word counts
```

T1 and T2 are ready immediately. T3 remains pending until both have completed successfully. If T1 fails, T3 is blocked and T2 remains ready. The order T1, T2, T3 is valid. So is T2, T1, T3. The graph shows prerequisites, not a record of work performed.

### Planning API and limits

Supply an existing LLMGateway, a ToolRegistry and an application-owned permission set. The planner only uses describeAvailable. Its interface has no tool dispatcher. The CLI in apps/playground/src/plan.ts shows the full setup.

```ts
import { Planner, TaskScheduler } from '@research/agent-core';

const permissions = new Set(['text:analyze', 'calculator:execute']);
const planner = new Planner({
  gateway, registry, permissions,
  config: { maxTasks: 6, maxAttempts: 2, maxDurationMs: 120000, maxDependenciesPerTask: 3 },
});
const controller = new AbortController();
const result = await planner.plan({
  objective: "Compare the lengths of 'hello' and 'welcome'.",
  signal: controller.signal,
});
if (result.success) {
  const allowed = new Set(registry.describeAvailable(permissions).map(t => t.name));
  const scheduler = new TaskScheduler(result.plan, allowed, planner.config);
  console.log(scheduler.getReadyTasks());
} else {
  console.error(result.error.code, result.metrics);
}
```

| Trusted setting | Default | Allowed integer range |
| --- | ---: | ---: |
| maxTasks | 8 | 1–1000 |
| maxAttempts | 3 | 1–10, including the first request |
| maxDurationMs | 300000 | 1–2147483647 |
| maxDependenciesPerTask | 4 | 0–999 |

The planner validates its configuration at construction. Invalid requests such as blank objectives throw before inference. One deadline covers all attempts. Each gateway call also respects LLM_TIMEOUT_MS. A shorter inference timeout ends planning early. Cancellation and transport failures do not trigger a retry. The planning result reports the final error and accumulated measurements. generatedTasks is the accepted task count, zero on failure. A failed generation can still contribute tokens. Missing usage remains unknown and makes usageComplete false.

### Trace the implementation

1. In packages/agent-core/src/planning, schemas.ts defines strict data contracts and types.ts infers application types. A task contains id, title, description, expectedOutcome, dependencies and requiredCapabilities. Use T1, T2 and so on. The objective, permissions, limits, statuses and results stay outside the generated plan.
2. In planner.ts, Planner.plan copies trusted capability descriptions into the prompt. It calls generateStructured with maxRetries set to zero. Structural failures and semantic failures share one retry budget. Each correction uses a controlled diagnostic and a validated task ID. The planner never replays untrusted response text as an instruction.
3. In validator.ts, validatePlan checks structure and task count, collects all IDs so forward references work, then rejects missing, self or duplicate dependencies and unauthorized names. The model can omit a necessary capability or misunderstand an objective. Validation cannot establish that its proposed work is sufficient.
4. In graph.ts, topologicalOrder first creates an outgoing list and incoming count per task. The second pass indexes children under their prerequisites. Roots enter a FIFO queue in input order. Each processed prerequisite decrements its children's counts. A child enters the queue exactly when its count becomes zero. If fewer tasks enter than exist, the remaining graph contains a cycle. Time and additional space are O(V + E) for V tasks and E dependencies.
5. In scheduler.ts, TaskScheduler revalidates and copies the definition before initializing private statuses. startTask requires ready. Only running tasks may complete or fail. Pending and ready tasks may be skipped. Unfinished pending, ready or running tasks may be cancelled. Completed, failed, blocked, skipped and cancelled states are terminal. refresh visits pending tasks in topological order so blocking propagates through all descendants in one pass. The scheduler performs no work outside its in-memory transitions.

### Test planning offline

```powershell
pnpm exec vitest run packages/agent-core/test/planning
pnpm typecheck
pnpm test
pnpm build
```

The planning tests cover the graph algorithm, validator rules, task transitions, isolated snapshots, retries, missing usage, cancellation and one deadline across attempts. The fixture runs scripted responses through the real gateway. The agent and single-round commands below remain separate from planning.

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
