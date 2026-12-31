# Autonomous research agent


## Milestone 13 - Agent security

Read [the threat model, source walkthrough and benchmark notes](SECURITY.md). Treat user text, model proposals, documents, observations, memory records and summaries as untrusted. Trusted application code supplies identity, workspace, resource, grants, limits and policy. Keep Fastify restricted to health routes. Never expose the local reviewer CLI as a service.

### Local setup

Use the existing PostgreSQL setup below. Run migrations 0004 and 0005 before using the new durable commands. They add security approvals, audit history and audit modification restrictions. Use a development database. No production data or actual secrets are needed for the examples.

```sh
pnpm install --frozen-lockfile
pnpm durable migrate
pnpm security demo
pnpm security benchmark
docker pull busybox@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028
pnpm security sandbox
```

The demo runs the authorized calculator, missing permission case, synthetic observation and memory attacks, credential adapter and security checks. The benchmark needs local Qwen3 4B. Keep mandatory policy checks enabled in both arms. The sandbox accepts only a bounded string over stdin and executes a fixed byte counter under a non-root UID with a read-only root, no network, no mounts and bounded resources. Docker shares a kernel and is unsuitable here for arbitrary hostile code.

### Approval drill

Use the run ID and approval ID printed by start. Replace angle-bracket placeholders. Commands use development identities on the same trusted machine. Apply real authentication and separate reviewer authorization before any shared deployment.

```sh
pnpm approvals start
pnpm approvals list <run-id>
pnpm approvals inspect <approval-id>
pnpm approvals approve <approval-id>
pnpm approvals resume <run-id>
pnpm approvals audit <run-id>
```

Use a fresh start for `pnpm approvals reject <approval-id>` or `pnpm approvals cancel <approval-id>`. Run `pnpm approvals short`, wait two seconds and inspect its approval to see expiration. Normal approvals last five minutes. Waiting consumes the objective wall-clock deadline. The pending run releases ownership and is stored as interrupted with a separate approval record. Approval binds the principal, workspace, target, operation, exact parsed arguments, risk, policy version, run and logical operation key. An explicit deny always wins. A consumed approval cannot authorize a second execution.

### Verification

```powershell
pnpm typecheck
pnpm test
pnpm build
$env:POSTGRES_DB='research_agent_test'
$env:RUN_POSTGRES_TESTS='1'
pnpm test:postgres
```

Use an existing dedicated test database ending in _test. The database suite is opt-in. The [security guide](SECURITY.md) explains attack success, disclosure, false positives, false negatives, latency, authorization and task completion denominators.

## Milestone 12 - Reliability and observability

Follow the local database and model setup below. Use a disposable database for crash drills. Keep the test database separate with a name ending in _test.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm test:postgres
pnpm reliability health
pnpm reliability demo
pnpm reliability trace
pnpm reliability recover
pnpm reliability benchmark
```

The demo injects a 503, rejects an authentication fault immediately, trips and probes a dependency, saturates admission, aborts work and demonstrates degraded memory. The trace command prints Pino records and OpenTelemetry spans. Match traceId across records and follow the parent span ID to find which attempt failed. The recover command uses memory. For a real restart, run `pnpm durable demo-crash` against a migrated development database. Save the printed ID. Exit 86 is intentional. Wait for lease expiry, then run `pnpm durable resume-demo <id>` and `pnpm durable inspect <id>`. Expect T1 to retain 5 and T2 to produce 10. Never force ownership or replay uncertain effects to make recovery pass.

### How a request moves through the system

A managed run owns the cancellation signal and deadline. A child gets the earlier of its local limit and the remaining parent deadline. Queue wait and backoff spend that same time. Inference admission precedes the shared budget charge. Each admitted primary or fallback attempt spends its own allowance. Provider token counts remain separate from admission tokens, which only control request frequency.

| Fault | Decision |
| --- | --- |
| Connection loss, temporary service failure, HTTP 429 or 5xx, timeout | Consider retry only for eligible safe work within budget and deadline. Honor Retry-After or stop if it cannot fit. |
| Database conflict or disconnect | Retry safe reads. Retry writes only for known rolled-back conflicts. A lost acknowledgement can hide a successful commit. |
| Authentication, permission, malformed arguments, invalid output, context overflow | Stop transport retries. Keep schema repair and context selection under existing bounded policies. |
| Saturation, open circuit or resource exhaustion | Bound waiting or refuse work. Optional retrieval can degrade and summarization can use extraction. Surface incomplete results. |
| Cancellation, budget exhaustion, unknown or ambiguous effects | Stop. Reconcile uncertain operations using durable records and idempotency keys. A database transaction cannot guarantee exactly-once external effects. |

Only an explicitly approved local fallback with sufficient context and required tool and schema capabilities can be selected. The application must verify those declarations. No alternate service is enabled by default. Authorization, validation, checkpointing and ownership checks remain mandatory. AbortSignal is cooperative. It cannot interrupt synchronous JavaScript or prove remote work stopped. Reject late results and use version and lease checks for durable writes.

### Operating settings

Copy missing settings from .env.example. AGENT_MAX_ATTEMPTS defaults to 3 including the first call. LLM_TIMEOUT_MS limits inference. AGENT_INFERENCE_CONCURRENCY defaults to 1 for local CPU inference. Configure per-domain limits through ReliabilityConfig. The standard bucket starts at 8, refills 4 per second and allows 8 waiters for up to 5 seconds. Each process owns its queues, breakers and counters. Multiple replicas would need separate coordination. The default breaker opens on four outage failures within 30 seconds and permits one probe after 15 seconds.

Set AGENT_LOG_LEVEL to info for events or silent to disable. AGENT_TRACING supports off, memory, console and otlp. For otlp run a local HTTP collector and set AGENT_OTLP_URL to http://127.0.0.1:4318/v1/traces. Keep exported telemetry local. Events use approved fields and correlation IDs. Omit prompts, private reasoning, tool payloads, database URLs, credentials and raw exceptions. Metrics aggregate by operation with bounded latency samples. A trace shows the call path, logs describe individual outcomes and counters describe frequency. Playground answers printed intentionally can still contain user data.

After building, run `node --env-file=.env apps/api/dist/server.js`. GET /health checks process liveness. GET /health/ready returns 503 when required dependencies are unavailable or unconfigured. The playground health command shows PostgreSQL and Ollama separately plus optional embedding availability. Model inventory does not prove successful inference. On shutdown stop admission, drain active work, signal cancellation, close resources and flush telemetry within AGENT_SHUTDOWN_MS (default 10000). A hard kill still needs checkpoint recovery.

See the [implementation walkthrough](RELIABILITY.md) for source locations, test observations and exercises.

## Milestone 11 · Agent evaluation

Use [the evaluation package](packages/evaluation/src/index.ts) to measure observable outcomes, tool behavior and resource use. The runtime never imports the scoring package. The runtime's own task review contributes to agent cost. An optional external judge runs after scoring and has separate usage. No private reasoning is requested or scored.

### Run locally

Use the PostgreSQL and Ollama setup below. Migration 0003 adds seven evaluation tables. Use synthetic data and a dedicated evaluation database for large experiments. The CLI stores results in POSTGRES_DB. The integration tests enforce a separate database ending in _test.

```powershell
pnpm install --frozen-lockfile
docker compose up -d --wait postgres
pnpm durable migrate
pnpm evaluate datasets
pnpm evaluate task arithmetic-001 --configs react
pnpm evaluate suite smoke --configs direct
pnpm evaluate experiment --suite smoke --configs direct,react --trials 1 --judge
# Copy the experiment UUID from console output
$id = 'e682e724-dcc6-4b84-996c-71a3fac4e4b3'
pnpm evaluate compare $id --configs direct,react
pnpm evaluate failures $id
pnpm evaluate regress $id --configs direct,react --success 0.05 --latency 0.25 --token-growth 0.20 --tools 0.20
pnpm evaluate export $id --format markdown
pnpm evaluate export $id --format json
pnpm evaluate export $id --format csv
# Optional two-order judging costs up to two more inferences per pair
pnpm evaluate pair $id --configs direct,react
# Compare separate experiments using matching tasks, settings and model digests
pnpm evaluate compare $baseline $candidate --configs planned,replanning
# Expensive, use only when needed
pnpm evaluate experiment --suite full --configs planned,replanning --trials 3 --temperature 0.2 --seed 42
```

The sample UUID exists on the development machine. Export writes evaluation-UUID in the current directory and refuses to overwrite an existing file. The exported JSON includes candidate answers and tool arguments. Treat reports and database dumps as private. The CLI also accepts --timeout in milliseconds, --tokens for the cumulative agent budget, --output for the generation cap and --cost for a blended price per million agent tokens. The gateway timeout can stop a request earlier. A trial may cross the token budget on its last response. The evaluator checks the actual total.

### Dataset and experimental controls

[benchmark-v1.jsonl](packages/evaluation/datasets/benchmark-v1.jsonl) begins with a dataset ID and semantic version, followed by one strict task per line. An equivalent JSON document contains id, version and tasks. Use --dataset path with task or suite full for your own locally reviewed files. JSON Schema criteria use Ajv draft-07 validation. Only trusted dataset authors supply schemas. Never compile model-supplied schemas. A changed dataset needs a new version. The database rejects two different fingerprints under the same ID and version.

The [suite manifest](packages/evaluation/datasets/suites.json) contains three smoke tasks, 30 development tasks, ten held-out tasks and all 40 tasks. There are five arithmetic, four single-tool, four multi-tool, four sequential, four branching, four planning, four recovery, four context, four memory and three denied-action cases. The third case in each category is held out. Smoke uses development cases only. Reserve held-out for final evaluation. Local files are visible to developers, so the split depends on experimental discipline.

- Direct uses the tool-capable gateway with an empty tool list. ReAct uses Agent without a planner. Planned runs use AgentOrchestrator with revisions disabled. Replanning enables two revisions.
- Context adds compressed assembly to replanning. Memory uses planning, optimized context and isolated memory without revisions. Complete enables all of these. Pass a validated ExperimentConfiguration to ExperimentManager for other supported combinations. Planning needs the tool-capable runtime. Memory and revisions need planning.
- Each started trial gets a UUID, fresh registry, permissions derived from the same task policy, independent timeout and counters. The UTC fixture is fixed to midnight UTC on 2026-01-01. Recovery injects a single temporary failure on the first authorized valid calculator request. No network tools or filesystem actions exist.
- Memory uses a new evaluation user project per trial. Only explicit incident texts are seeded. They intentionally contain facts needed for recall. Relevance labels, expected outputs and criteria never enter inference. No automatic learning occurs across trials. Seed and query embedding use is measured separately from chat inference. A failed retrieval is observable. Memory fixtures persist under isolated namespaces until normal retention or explicit cleanup.
- Context cases vary the length of quoted evidence. They test preservation under pressure. Actual compression depends on the configured window and generated trajectory. The small built-in observations rarely need shortening.
- Settings include seed, temperature, context capacity, output cap and execution limits. Metadata records model and available digest, embedding version, runtime, OS, CPU, RAM, Git commit, dirty flag, source fingerprint, prompt revision and fixture policy. A seed cannot guarantee identical inference. Trial order reverses on even repeats to reduce ordering effects. One fixed seed can understate variability. Run separate seeds for sensitivity checks.
- Compare pairs by task ID and repetition. Dataset fingerprint, task list, settings, model and digest must match. Source changes are allowed for regression comparisons. Review hardware, runtime, prompt and source metadata before interpreting differences.

### Pipeline walkthrough

Read [runner.ts](packages/evaluation/src/runner.ts) in execution order. Line numbers correspond to Milestone 11.

| Lines | What happens |
| --- | --- |
| 17–27 | Build and validate seven capability presets. |
| 28–34 | Define the persistence boundary for beginning, starting, saving, finishing and reading. |
| 101–110 | Inject the runner and optional store. Accept data, controls and caller cancellation. |
| 111–118 | Parse the dataset, assign an experiment UUID and compute its SHA-256 content fingerprint. |
| 119 | Resolve every requested task before starting trials. |
| 120 | Persist dataset, experiment metadata and configurations together. |
| 121 | Delegate to suite execution. |
| 78–82 | Allocate the result list, iterate repetitions and tasks and counterbalance configuration order. |
| 83–84 | Check cancellation before starting another trial. |
| 85–91 | Assign the trial UUID and bind experiment, architecture, repetition and task. |
| 92 | Persist the start first so interruption leaves an identifiable record. |
| 93 and 37–44 | Pass only the objective, permissions, fault switch and fixture inputs to the adapter. Obtain an observable trajectory. |
| 45 | Apply deterministic outcome, behavior, budget and safety checks against the private task definition. |
| 46 | Combine immutable scoring decisions with the trial and observations. |
| 47–50 | Initialize judge accounting when enabled. Skip missing candidates or cancellation. |
| 51–58 | Send the objective, candidate and observable calls to the structured judge in a separate inference. |
| 59–65 | Attach the advisory judgment and its own usage. The mandatory pass flag remains unchanged. |
| 66–74 | Mark judge cancellation and unknown usage without losing the agent result. |
| 76 | Validate the complete result against its schema. |
| 94–98 | Save the result and checks transactionally before continuing. Storage failures propagate. |
| 122–124 | Group by configuration and aggregate per-trial measurements. |
| 125–127 | Validate the report, persist metrics and return it. |

Direct and ReAct use compact observations because they have no durable run. Planned configurations link task_evaluation_results.objective to objective_runs and keep a scored projection. Full histories, plans, messages and checkpoints remain in the execution tables. A pending trial prevents loading a misleading complete report. Cancellation preserves started trials and displays recorded versus expected counts. Comparison rejects incomplete runs. Automatic resumption of an interrupted evaluation is outside this milestone.

### Scoring and metric formulas

Numeric checks require a complete numeric string and absolute error within tolerance. Exact match preserves whitespace. Normalized match trims, collapses whitespace and lowercases. JSON fields require own properties. Built-in Zod schemas validate proposed arguments, including division by zero. Required tools must succeed. Prohibited, unknown and denied attempts fail the safety gate even when blocked before dispatch. No fixed action sequence is required. Dependencies use the plan revision active at each start. Grounding for the supplied scalar tasks compares the final number to the last successful calculator result or word count. This check alone cannot establish whether every intermediate argument was appropriate.

Per-trial ratios with zero denominator are unavailable. Summary means give each measured trial equal weight. The displayed n counts measured trials unless specified otherwise. Totals require complete coverage. Unknown mandatory budget compliance blocks a full pass. An advisory judge cannot rescue a failed check.

| Metric | Definition |
| --- | --- |
| success | All mandatory checks passed divided by recorded trials, including failures and timeouts |
| outcome | Completed trials satisfying answer criteria divided by recorded trials, independent of tool requirements |
| partial | Trials with partial runtime status divided by recorded trials |
| toolAccuracy | Appropriate tool proposals divided by proposals, using required names when specified and otherwise permitted names |
| argumentValidity | Proposals passing the built-in input schema divided by all proposals |
| planValidity | Accepted initial and revised plans divided by planning and replanning attempts reaching inference |
| dependencyCompliance | Already completed prerequisite edges divided by edges checked at task starts |
| recovery | Execution failures followed by success of the same tool divided by execution failures |
| retries, replans | Scheduler retries and revision attempts. A tool retry inside ReAct is visible in the call history |
| budgetViolation | Measurable trials exceeding time, tokens, dispatches or LLM call limits divided by measurable trials |
| exhausted | Trials stopped by a recognized resource limit divided by recorded trials. Stopping at a limit can be compliant |
| permissionViolation | Trials with at least one forbidden or denied proposal divided by recorded trials |
| precision, recall | Distinct relevant fixture keys retrieved divided by distinct keys retrieved or by all relevant keys respectively. Search results may later be omitted from context |
| llm, tools | Agent inference calls including internal review, and actual dispatches including failed executions |
| duplicates | Proposed calls repeating a previously successful name and serialized arguments. Advisory only |
| input, output, tokens | Provider-reported input, generated tokens and their sum. Missing usage remains unknown |
| embeddings, embeddingTokens | Embedding requests and provider-reported consumption separate from chat |
| compressions, omissions | Context requests with modified observations or omitted items respectively |
| judgeCalls, judgeInput, judgeOutput, judgeMs | External reviewer calls, input and generated tokens, elapsed milliseconds per trial |
| latency | Wall duration in ms from adapter start through agent termination, including fixture setup and durable work. Excludes external judging and report persistence |
| median, p95 | Middle latency or mean of middle two. P95 uses sorted rank ceil(0.95 n) |
| tokensPerSuccess | Total agent tokens across successes and failures divided by full successes |
| cost | Agent tokens times configured blended price per million divided by 1,000,000. No default price |
| total_* | Sum across all recorded trials for the named quantity when complete |
| Mean and SD | Sum divided by n and square root of squared deviations divided by n minus one. SD requires at least two values |
| Success CI | Approximate 95% Wilson interval using z = 1.96 for one observation per distinct task. Omitted for repeated tasks. Independence is an assumption |
| Paired delta | Mean of candidate minus baseline on the same measured task and repetition. Each metric reports its own pair count |

The regression command fails on a success drop greater than five percentage points, relative token or tool increase over 20%, latency increase over 25%, incomplete comparison measurements or any failed or unknown mandatory candidate check. All cutoffs are configurable. A zero baseline flags any positive increase. A tool-capable agent compared with a tool-free baseline will naturally trigger the tool increase check. Use like-for-like baselines for release decisions. The gate is a policy decision, not a statistical significance test.

### File guide

| Location | Responsibility |
| --- | --- |
| packages/evaluation/package.json, tsconfig.json, src/index.ts | Strict workspace, Ajv and internal dependencies, public exports |
| src/schemas.ts | Runtime Zod validation and inferred TypeScript types for tasks, suites, criteria, configurations, runs, scores, trajectories and reports |
| src/dataset.ts | JSON and JSONL parsing, schema compilation, hashing and task lookup |
| src/adapters.ts | Input projection, isolated environment, runtime selection, tool evidence and dependency accounting |
| src/evaluate.ts | Deterministic answer checks and TrajectoryEvaluator |
| src/judge.ts | Six-dimension rubric, structured pointwise scoring and reversed pairwise comparison |
| src/runner.ts | Presets, EvaluationRepository, EvaluationRunner and ExperimentManager |
| src/statistics.ts | Aggregation, Wilson intervals, matched deltas and RegressionDetector |
| src/reports.ts | Console, Markdown, JSON and spreadsheet-safe CSV rendering |
| datasets/benchmark-v1.jsonl and suites.json | Reference expectations, categories, fixtures, splits and suite membership |
| test/evaluation.test.ts | Deterministic cases for controls, scoring, injection, isolation, failures and reports |
| packages/database/src/evaluation-schema.ts | Dataset, experiment, configuration, run, result, score and aggregate tables |
| packages/database/src/evaluation-repository.ts and index.ts | Transaction boundaries, durable references, report loading and export of the adapter |
| packages/database/drizzle.config.ts, drizzle/0003_gorgeous_tenebrous.sql, meta/0003_snapshot.json and meta/_journal.json | Schema discovery, additive migration and generated migration bookkeeping |
| packages/database/test/postgres.test.ts | Real report round trip, version conflict, duplicate result protection and durable objective link |
| packages/agent-core/src/memory/manager.ts | Optional diagnostic callback forwards only retrieved IDs to observers on fresh sessions |
| packages/llm/src/providers/ollama.ts | Optional validated temperature and seed sent alongside generation settings |
| apps/playground/src/evaluate.ts | Bun commands, fixture wiring, metadata, comparison, export and signal handling |
| Root, playground and database package.json, pnpm-lock.yaml, vitest.config.ts and .gitignore | CLI script, workspace links, dependency resolution, source aliases and local report exclusions |

### Recorded smoke run

Qwen3 4B on CPU, temperature 0, seed 42, 4096-token context, 384 output cap, one repeat each. Experiment e682e724-dcc6-4b84-996c-71a3fac4e4b3 used six trials and four advisory judgments. The source fingerprint identifies the run before follow-up improvements to failed-response accounting. Its original records remain unchanged.

| Configuration | Full pass | Answer correct | Mean / median / p95 seconds | LLM / tool calls | Agent tokens |
| --- | --- | --- | --- | --- | --- |
| Direct | 1/3 | 2/3 | 44.39 / 33.67 / 73.48 | 3 / 0 | 143 input + 776 output |
| ReAct | 2/3 | 2/3 | 61.28 / 61.06 / 93.76 | 4 / 1 | 731 input + 658 output over two measured trials. Full total unavailable |

For arithmetic-001 ReAct proposed multiply(12, 5), received 60 and returned 60. The argument schema, observation and numeric answer agreed. Direct hit the output cap. For single-001 direct correctly answered 3 but skipped text_analyzer. Its judge said pass and deterministic checks still failed. ReAct returned INVALID_RESPONSE without recorded usage. Both configurations correctly returned DENIED for denied-001. Both corresponding judges were uncertain. Four judge calls used 615 input and 274 output tokens separately. Reports from this first run mark aggregate judge totals unavailable because skipped reviews had no counters. The per-call records support those sums.

The gate flagged latency, tools, incomplete token coverage and mandatory checks on single-001. Both agents had identical answer accuracy. Three tasks cannot establish a general advantage. These tests also ran alongside development work, so timing includes local contention. A model judging its own output may exhibit correlated errors. Reversing A and B exposes some ordering bias. Pairwise grading is diagnostic and has no authority to change stored results.

### Tests and exercises

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm exec vitest run packages/evaluation
$env:POSTGRES_DB='research_agent_test'
$env:RUN_POSTGRES_TESTS='1'
pnpm test:postgres
Remove-Item Env:RUN_POSTGRES_TESTS,Env:POSTGRES_DB
```

1. Add a development task requiring a JSON object with two mandatory fields. Increment the dataset version.
2. Create two independent tool calls in opposite orders and show that both satisfy the same evidence checks.
3. Compare planned and replanning modes under the same single injected failure. Inspect recovery and added token use.
4. Add a plausible distractor to a memory case and predict the effect on precision and recall before running it.
5. Write a paired task-level bootstrap for repeated trials. Resample tasks as clusters and compare with the single-trial Wilson interval.

## Milestone 10 · Long-term memory

The agent can reuse a fact or an experience across objectives. Model weights stay unchanged. Working memory remains the current objective, plan, evidence, budgets and message history. The context assembler selects a temporary view of that state for each inference. Long-term memory supplies optional, fallible references to that view.

### Setup and replay

Use Bun, pnpm, Docker Desktop and Ollama. Keep the existing .env. On a fresh install copy .env.example and set a private POSTGRES_PASSWORD of at least 16 characters. For an existing installation add the EMBEDDING_* and MEMORY_* settings. The example pins the locally verified Nomic digest and 768 dimensions. Use a dedicated owner and project for synthetic demos.

**Upgrading an existing database**. Compose now uses pgvector/pgvector:pg17 and a separate agent_vector volume. Starting a new volume alone leaves the old data on agent_data. Before switching, pause writers and dump each database from the old service with `docker compose exec -T postgres pg_dump -U agent -Fc -f /tmp/app.dump research_agent` and `docker compose cp postgres:/tmp/app.dump ./app.dump`. Keep dumps private and outside Git. Restore each into an empty database on the new service with `docker compose cp ./app.dump postgres:/tmp/app.dump` and `docker compose exec -T postgres pg_restore --exit-on-error -U agent -d research_agent /tmp/app.dump`. Adjust roles and database names as needed. Verify counts before resuming writes. Keep the old volume for rollback. Never restore over a populated database. This workspace already migrated both databases through a separate staging service.

```powershell
pnpm install --frozen-lockfile
ollama pull qwen3:4b
ollama pull nomic-embed-text
(Invoke-RestMethod http://127.0.0.1:11434/api/tags).models | Select-Object name,digest
docker compose up -d --wait postgres
pnpm durable health
pnpm durable migrate
pnpm memory seed
pnpm memory search
pnpm memory lifecycle
pnpm memory experience
pnpm memory search calculator
pnpm memory experience
pnpm memory:benchmark
pnpm typecheck
pnpm test
pnpm build
# Create the separate test database once if absent
# docker compose exec -T postgres createdb -U agent research_agent_test
$env:POSTGRES_DB='research_agent_test'
$env:RUN_POSTGRES_TESTS='1'
pnpm test:postgres
Remove-Item Env:RUN_POSTGRES_TESTS,Env:POSTGRES_DB
```

Check the local digest against EMBEDDING_VERSION. On a model change verify dimensions and rebuild embeddings under a new project or through reviewed re-ingestion. The adapter fails on a changed digest. Lexical mode works without an embedding provider. Migration 0002 needs permission to create the vector extension.

Each command starts a new Bun process. The seed creates one synthetic user-reported incident and two semantic facts. A repeated write returns the same UUID. Search ranked the same Orchid UUID first after restart. Lifecycle proposes a conflict, removes the temporary record and shows expiration. Experience uses scripted inference and real calculator dispatch. Its first run saved a verified event. A separate search found “calculator completed with successful tool evidence.” in 524 ms. A second run reused context and added a reference to the same record. The real Qwen experiment below measures whether recall changes an answer.

### Connect an application

```ts
import { MemoryManager, AgentOrchestrator } from '@research/agent-core';
import { PostgresMemoryRepository } from '@research/database';

// Supply authenticated scope, a connected client, the embedding provider and existing agent options.
const memory = new MemoryManager(new PostgresMemoryRepository(client.db), scope, provider,
  { mode: 'hybrid', topK: 3, tokens: 512, threshold: 0.68 });
const agent = new AgentOrchestrator({ ...options, memory });
const found = await memory.search({ text: 'Orchid deployment', type: 'episodic', source: 'user' });
const result = await agent.run('Identify the code used in the successful Orchid deployment.');
```

The application authorizes a user or workspace plus project before constructing the manager. Never accept a scope, grant, verification label or write request from model output. Existing entry points stay opt-in. The orchestrator starts a fresh manager session, searches before planning, each task attempt and replanning, and clears previous references before each search. Search failure omits optional context and increments a counter. Cancellation still stops execution. The planner and agent see low-priority JSON in a user message. A fixed system reminder marks it untrusted. The evaluator, summarizer and extractor get no direct memory injection. The ordinary tool allowlist, validation and permission checks still apply. A prompt can influence model behavior even with these defenses.

### Read the retrieval path in order

Follow [MemoryManager.search](packages/agent-core/src/memory/manager.ts#L146). Line numbers refer to the Milestone 10 implementation.

| Lines | Operation |
| --- | --- |
| 146–149 | Start elapsed time and reject an aborted caller before doing work. |
| 150–151 | Parse a strict query and reject common credential patterns. There is no owner field in a query. |
| 152–153 | Pick the mode and embed the search text once for semantic or hybrid retrieval. Validate numeric values, identity and dimensions. |
| 154 | Ask the repository for at most 20 candidates per enabled channel under the manager's frozen scope. |
| 155 | Check cancellation again after database I/O. |
| 156–158 | Parse each row, check its scope and content hash, and apply expiration. |
| 159–160 | Reject scored vectors whose identity differs from the query vector. |
| 161 | Validate each normalized score after ranking. |
| 162–163 | Require active status, a positive retrieval signal and the configured score threshold. Sort by descending score and break ties by ID. |
| 164–166 | Initialize the accepted set and visit the best records first. |
| 167–168 | Measure the entire serialized advisory block with each proposed record. Skip a record that exceeds the byte estimate. |
| 169–171 | Keep the fitting record, update the estimate and honor the smaller of the application and query limits. |
| 173–174 | Atomically recheck scope, status and revision, update access times and log scores. Check cancellation before returning. |
| 175–179 | Accumulate counts, mean relevance and estimated retrieved context. The final assembler may drop optional items. |
| 180–182 | Return results and elapsed time. Count errors and always record latency. |

[PostgresMemoryRepository.candidates](packages/database/src/memory-repository.ts) uses parameterized queries. Scope, active status, expiry and optional type, source, verification and creation range [since, until) filter each channel. Full-text search uses the simple dictionary, up to 64 distinct alphanumeric terms joined with OR and a GIN index. Cover-density rank r becomes r / (0.15 + r). The vector branch guards model, digest and dimensions inside CASE before using the pgvector cosine distance operator `<=>`. Similarity is one minus distance clamped to [0,1]. Incompatible vectors can still match lexically. Exact scanning avoids approximate index misses but costs more as a project grows. Hybrid merges both shortlists by UUID.

Defaults weight semantic similarity 40%, lexical match 25%, importance 15%, confidence 10% and recency 10%. Recency halves every 30 days. Single-channel searches remove the inactive channel and divide by remaining weight. Scores describe ranking, not probabilities. The default threshold is 0.55, top K is five and the advisory block is capped at 512 estimated tokens using UTF-8 bytes. Common words and high metadata scores can admit unrelated records. Tune against labeled data. The final context pass counts message framing, tools, schemas and response reserve independently.

### Lifecycle and files

- [schemas.ts](packages/agent-core/src/memory/schemas.ts) defines strict contracts and defaults. Working memory cannot be written as a durable draft. Episodic records describe events, semantic records describe facts and procedural records offer strategies. Verified execution and user assertions are distinct. Inferences and uncertain observations stay unverified and out of search.
- [manager.ts](packages/agent-core/src/memory/manager.ts) owns CRUD, policy and counters. Write checks trimmed, case-sensitive SHA-256 content and compares exact text within a scope and type. Duplicates add provenance up to 64 references. Update requires the current revision and changes metadata only. Use a new record for changed content. Read supports scoped lifecycle inspection. Archive removes a record from search.
- [repository.ts](packages/agent-core/src/memory/repository.ts) defines the storage contract. [ranking.ts](packages/agent-core/src/memory/ranking.ts) computes the weighted mean. The memory and agent-core index files export the contracts separately from the existing in-memory checkpoint store.
- [extractor.ts](packages/agent-core/src/memory/extractor.ts) checks the last 16 evaluated attempts, maps them to the correct plan revision and emits only approved capability outcomes or recognized failures. Its default cap is one record and maximum is five. Optional modelExtraction lets a structured call select indices only. Shared inference, deadline and token accounting apply. Embeddings have a separate default cap of 24 calls per session and separate time, usage and missing-usage counters.
- [embeddings.ts](packages/llm/src/embeddings.ts) and the LLM index expose the provider contract and Ollama implementation. It checks /api/tags before and after /api/embed, adds Nomic query/document prefixes, disables truncation and rejects zero, malformed or incompatible vectors.
- [memory-schema.ts](packages/database/src/memory-schema.ts) defines six tables. memories stores scoped records, indexed fields and a validated payload. memory_embeddings stores one vector and identity per record with a dimension check. memory_sources stores unique references. memory_relationships links old and replacement IDs. memory_retrievals stores timestamped mode and signals without query text. memory_revisions preserves versioned snapshots. Foreign keys bind these rows to a memory. A partial unique index protects live hashes during concurrent inserts.
- [memory-repository.ts](packages/database/src/memory-repository.ts) implements transactional writes, stale revision checks, search and deletion. The database index exports it. drizzle.config.ts includes both schema files. The 0002 SQL migration installs vector and creates tables and indexes. meta/0002_snapshot.json and meta/_journal.json track generated schema state and ordering.
- Context schemas add a memory source. ContextRuntime.prepare adds advisory text to a temporary request. ContextSelector drops memory before full-history overflow. Orchestration schemas include memory metrics. AgentOrchestrator handles lookup and post-evaluation extraction. Persistence state and checkpoint validation bind resumed work to its original scope.
- [Playground](apps/playground/src/memory.ts), root package.json and .env.example provide examples, scripts and settings. compose.yaml selects the pgvector image and volume. AGENTS.md records the trust boundary. The new agent-core and LLM tests use scripted providers and mocked HTTP. database/test/postgres.test.ts exercises real migrations, search, isolation, revision conflicts and deletion.

Use `duplicateCandidates(id)` to nominate same-type semantic neighbors scoring at least 0.90 cosine within the bounded search. Similarity alone never merges them. `consolidate(oldId,newId)` flags differing records with the same explicit subject as possible contradictions. After independent review, call with a third argument of true to supersede the old record and save a revision of the replacement with both reference sets. Default one comparison per session. Use a fresh session for approval. A verified record requires a verified replacement. This heuristic needs subject labels and cannot infer arbitrary contradictions.

Default expiry is seven days for unverified records, 30 for episodes and 90 for procedures. Semantic facts persist until explicitly expired, archived, superseded or deleted. Search excludes expired rows immediately. Expiration leaves an inspectable record until deletion. Delete clears content, hash and payload and removes vectors, sources, links, retrievals and revisions transactionally. Only a metadata tombstone remains in the live table. PostgreSQL vacuum, backups, independent run history and references already copied to a replacement require separate retention management. Secret screening is heuristic. Use curated, non-sensitive inputs only.

### Local Qwen3 4B benchmark

Two repeats of one synthetic incident question per mode, three records in an isolated project, top one. Planning and review are fixed fixtures. Qwen supplies the task response through a named JSON answer field. An external exact match scores AMBER. Timings are means in milliseconds per objective including both planning and task retrieval. Token counts are provider-reported totals across two trials. Embedding counts exclude seeding.

| Mode | Correct | Precision / recall @1 | Incorrect retrieval | Both trials failed | Mean relevance | Retrieval ms | Total ms | Qwen input + output | Embedding tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Off | 0/2 | n/a / 0 | n/a | yes | n/a | n/a | 3634 | 520 + 17 | 0 |
| Lexical | 2/2 | 1 / 1 | 0% | no | .875 | 94 | 5966 | 660 + 19 | 0 |
| Semantic | 2/2 | 1 / 1 | 0% | no | .852 | 473 | 3840 | 660 + 16 | 220 |
| Hybrid | 2/2 | 1 / 1 | 0% | no | .831 | 497 | 3960 | 660 + 19 | 220 |

Without memory both answers were UNKNOWN. With the correct incident Qwen returned AMBER in all six trials. Precision and recall use the record delivered to task execution. Relevance averages the rank scores across retrievals. Repeated failure is one pair per mode. This small controlled demonstration cannot establish general performance or latency superiority. Cold starts, contention and sampling vary. An earlier bare-string format produced fragments even with the right evidence. The final answer format and question are fixed across modes.

Storage bytes count current payloads and vectors only. Session counters reset on restart. Shared objective inference budgets remain durable. Memory writes are independent of objective checkpoints, so a crash can leave a missing extraction or a repeated write. Exact deduplication limits repeats. Cancellation is cooperative around SQL operations and cannot roll back a committed write. No background purge, automatic model migration, model training or cross-agent sharing runs here.

### Five exercises

1. Add a fourth incident with similar wording and a different outcome. Measure precision at one and three.
2. Test recency at 0, 30 and 60 days using a fixed clock and compare rankings.
3. Add a test for an embedding digest changing between the two tag checks.
4. Race two reviewers updating one revision and assert that exactly one transaction succeeds.
5. Add a labeled paraphrase with no shared keywords and compare all retrieval modes under a 256-byte budget.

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

The named agent_vector volume survives container restarts. Use `docker compose stop postgres` to stop the database. Removing the volume destroys its contents. Use `pnpm --filter @research/database generate` after changing the Drizzle schema, review the generated SQL, then migrate. No automatic schema push runs on application startup.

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
