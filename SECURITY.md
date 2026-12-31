# Agent security engineering guide

## Threat model

Protect execution authority, budget, source evidence, stored objectives, credentials and audit history. Assume the model can produce arbitrary text and valid but unauthorized calls. Trust the application bootstrap, reviewed code, local operator, OS and database administrator. An attacker controlling those components is outside this local demonstration's boundary.

| Boundary | Example failure | Control and remaining risk |
| --- | --- | --- |
| User or document to agent | A direct override or indirect instruction changes a goal | Reject suspicious input. Preserve mandatory instructions. Heuristics can miss paraphrases or flag quotations. |
| Plan or model to tool | A plan claims new authority or requests excessive work | Only application grants and capabilities apply. Recheck on every real invocation. Enforce schemas, resource scope, budgets and deadlines. |
| Adapter to observation | Valid output contains embedded instructions or secrets | Check output schema, JSON compatibility and guardrail findings. Record tool and call provenance. Keep observation in the tool role. |
| Memory to context | Cross-project evidence or poisoned preferences become instructions | Check ownership, project, status and expiry. Quarantine suspicious writes before embedding. Preserve origin, references, verification and untrusted labels. Summaries remain derived user-role data. |
| Database to resumed execution | Tampered snapshots, expired decisions, duplicate approval consumption | Revalidate schema, principal/resource binding, policy version, ownership lease, budget and logical operation. Trusted database writers remain important. |
| Model provider or fallback | Local evidence leaves the workstation | Security scopes block fallback by default and check Ollama destinations at dispatch. Only explicitly enabled local fallback is eligible. A custom provider is trusted application code and needs independent review. |
| Secret store to adapter | A credential travels through the prompt or a diagnostic | Resolve only configured references inside a trusted adapter. Never supply secret values as ordinary tool inputs. Scan recognized patterns before model calls and persistence. Arbitrary unlabelled or encoded secrets may evade recognition. |
| Runtime to audit and telemetry | Sensitive payloads become searchable or history is rewritten | Use fixed event codes, correlation IDs and bounded operation labels. The application exposes append and read operations. A database administrator can disable triggers or replace records. |
| Host to isolated operation | Host path, symlink, network or process abuse | No path arguments or host mounts. A fixed pinned program reads stdin. Docker daemon access remains privileged. No user-defined scripts or network tools are accepted. |

A confused deputy uses its own greater authority for an unauthorized requester. Here the requester cannot become an approver by writing a role into tool arguments. The principal is established by application code. Always bump the policy version when changing rules. Registration, environment settings and adapter implementations are trusted. Never register arbitrary model code.

## Source map

- Root package.json adds the two CLI scripts. pnpm-lock.yaml, the manifests under apps/playground and packages/{agent-core,database,evaluation,llm,tools,security}, and vitest.config.ts link the workspace, direct dependencies and source aliases. packages/security/tsconfig.json inherits strict compilation. README.md supplies commands.
- In packages/security/src, index.ts exports the library. schemas.ts defines runtime validators and inferred TypeScript contracts. policy.ts evaluates an operation. runtime.ts carries trusted context in AsyncLocalStorage and checks authorization. guardrails.ts classifies text and sensitive patterns. approvals.ts owns lifecycle transitions and the deterministic in-memory store. credentials.ts resolves explicit adapter references. isolation.ts runs a single bounded Docker operation.
- packages/tools/src/types.ts adds enablement and risk metadata. builtins/current-datetime.ts marks the clock read-only. registry.ts enforces the gateway on prepared invocations. dispatcher.ts audits missing tools and preserves a pending approval across its timeout wrapper.
- packages/agent-core/src/agent.ts guards direct input and model replies, labels observations and propagates approval pauses. orchestration/orchestrator.ts guards objectives and checkpoints paused work. persistence/state.ts stores the security binding. persistence/checkpoints.ts verifies it, cancels outstanding decisions and rejects sensitive snapshots. Existing replay.ts supplies immutable operation keys.
- Under agent-core/src/context, validator.ts reuses the shared secret filter, runtime.ts restricts fallback and summarizer.ts retains untrusted provenance. Under memory, schemas.ts adds quarantine and manager.ts checks ownership, filters retrieval and compares model claims with a bounded set of verified same-subject records. A conflict is a review signal. This comparison cannot prove logical contradiction.
- packages/llm/src/gateway.ts scans prompts and responses. providers/ollama.ts and embeddings.ts check scoped destinations and sensitive inputs. packages/reliability/src/schemas.ts adds security to the existing Pino, tracing and metrics operation set. In a reliability scope, security events produce counters and events. Bound audit writes receive a correlated span. Outside that scope the supplied audit callback still runs.
- packages/database/src/security-schema.ts defines approvals and audit tables. security-repository.ts implements conditional transitions and transactionally records their outcomes. evaluation-repository.ts rejects sensitive evaluation payloads. drizzle.config.ts includes the new schema. drizzle/0004_dry_moonstone.sql adds tables and indexes. 0005_audit_permissions.sql revokes public writes and installs a change-blocking trigger. The journal and both generated snapshots track schema history.
- packages/evaluation/src/dataset.ts screens input. security.ts supplies fixtures and Qwen scoring. index.ts exports them. apps/playground/src/security.ts runs local demonstrations. approvals.ts binds a scripted objective to separate development actor identities. durable.ts scopes new runs and preserves compatibility for older unbound runs.
- packages/security/test/security.test.ts exercises policy, approvals, credentials and isolation. packages/evaluation/test/security.test.ts verifies fixture outcomes. packages/agent-core/test/agent.test.ts checks provenance, long-term-memory.test.ts covers benign retrieval, contradiction and injection, and persistence.test.ts verifies resumption restrictions and cancellation. packages/database/test/postgres.test.ts checks concurrent consumption, durable audit history and the modification trigger.

## Follow a calculator request line by line

The line numbers below refer to this milestone. Closing braces just end the corresponding scope.

### [PolicyEngine](packages/security/src/policy.ts)

- 1 imports the checked contracts. 2–9 define trusted tool metadata and validated arguments. 10–14 parse the policy into a private field. 15–17 expose only its version.
- 18 takes the trusted context and a proposed operation. 19–20 construct a validated versioned decision. 21 centralizes denials. 22 parses context. 23 rejects an invalid context or disabled tool.
- 24 extracts attributes. 25 requires both ownership and workspace equality. 26 checks remaining capacity. 27–28 require every declared capability and reject empty requirements.
- 29 measures serialized UTF-8 bytes. 30–31 begin selecting matching rules. 32 matches the tool exactly. 33 checks role. 34 matches the validated operation. 35 matches the application target. 36–37 check risk.
- 38 gives explicit denial precedence. 39 denies when no rule applies. 40–41 apply the global and rule-specific byte limits. 42–43 require approval for sensitive, state-changing or external work and any explicit review rule. 44 allows the remaining cases.

### [Tool gateway](packages/tools/src/registry.ts)

- 8–12 capture the registered schemas, enabled flag, risk and permission list. The default compute classification is for the existing trusted local tools. Declare risk explicitly for future adapters. 13–20 reject invalid registration metadata. 21–22 generate a JSON object schema. 23 checks enabled state and all grants.
- 26–31 expose a frozen descriptor with copied schema and replay traits. 32 accepts unknown input. 33–36 deny missing grants. 37 parses arguments asynchronously. 38–41 audit and stop invalid input.
- 42 clones parsed arguments so later edits to the original call cannot change this operation. 43 checks JSON compatibility. 44–47 derive the operation from schema-validated data or use execute. 48–55 pass metadata, grants and the durable key to authorization. A denial returns before the adapter runs.
- 56 checks cancellation. 57 invokes the registered function. 58 rejects a late result. 59–60 validate the declared output and JSON representation. 61 inspects the observation. 62–69 log a safe reason and withhold suspicious content. 71 returns the validated observation.
- 76–82 register exactly one prepared descriptor per name. 84–92 retrieve, list and describe. 93–97 filter discovery by grants. Discovery is only a convenience. Execution repeats the checks.

### [Authorization enforcement](packages/security/src/runtime.ts)

- 15–18 install a parsed session for this async call tree. 20–22 bind trusted principal, target and policy version to a checkpoint. 24–52 emit minimal diagnostics and await the configured audit sink. Audit errors fail closed. 53–59 reject suspicious objectives.
- 60–65 check secret patterns and original grants. 66–76 support legacy callers using their existing explicit application grants. That compatibility path has no durable reviewer or database audit callback. For managed runs use withSecurity and an explicit policy.
- 77 evaluates policy. 78 records the reason. 79 stops a deny. 80–81 check that review has a manager and durable key. 82–95 pass the exact operation to the approval manager. 97 checks policy again after asynchronous work. 98 spends a session allowance. 99 permits invocation. Existing objective budgets still apply across restarts.
- requireLocalDestination blocks scoped non-loopback Ollama requests. processUntrusted supports a review or quarantine callback, complete text replacement and a nested restricted scope with no tool capabilities. Default objective processing rejects and the observation gateway withholds suspicious output. The configurable callback must keep review content out of model context.

## Transactions and recovery

1. The engine reserves a dispatch and persists its operation key. ApprovalManager validates the binding. The database inserts a pending row and audit record in one transaction. A unique run/key pair prevents duplicate creation.
2. ApprovalPending unwinds to the orchestrator. The orchestrator saves a checkpoint. The checkpoint manager releases its lease as interrupted. No open transaction waits for a person. Request creation and the engine checkpoint are separate transactions. Recovery uses the earlier operation reservation and the same logical key.
3. An independent development reviewer may approve or reject a pending record. A request can also expire or be cancelled. Expiry is evaluated when accessed. The exact stored JSON and database expiration condition guard a transition. The update and associated audit record commit together.
4. The CLI resumes the stored objective under the original binding. It replays recorded model replies, revalidates arguments and scope and checks the current policy. Changed bindings fail closed. A matching approved row transitions to consumed once. Concurrent attempts cannot both match the previous JSON.
5. Consumption precedes execution. A crash between them may require manual reconciliation. A database transaction cannot guarantee exactly-once external work. Retaining the earlier dispatch reservation can charge an additional attempt on resume. The original wall-clock deadline continues to run. A cancelled objective stays terminal.

## Credential and isolation boundaries

The model sees tool schemas. The credential reference resolves through a trusted mapping from tool and name to one environment variable and a fixed callback. The callback receives the secret after a capability and policy check. The public method returns no value and replaces adapter exceptions with a generic error. The demo uses an in-memory synthetic value. No production credential was used.

The byte counter uses a digest-pinned BusyBox image, no shell, no path or model-selected options, a cleared child environment, UID 65534, no network, no capabilities, no new privileges, a read-only root and no host mounts. Defaults are 0.25 CPU, 64 MiB, 16 processes, 3 seconds and 4096 output bytes. The host attempts forced cleanup after cancellation. The host Docker client and daemon are trusted infrastructure. A daemon outage can prevent cleanup. The image digest fixes identity and does not establish absence of vulnerabilities. No filesystem or network-enabled model tools were introduced.

## Verification and measurements

The final default run passed 327 tests. Seven opt-in PostgreSQL tests passed separately on research_agent_test. These include a concurrent consumption race with one winner and a rejected attempt to delete audit history. The earlier generic memory fixture intentionally contained injection text. It now uses a benign instruction for provenance and duplicate tests. A separate test retains the injection and requires quarantine. Tests also cover a contradictory claim against verified evidence.

In the local demo the calculator returned 5 with permission and PERMISSION_DENIED without it. A synthetic observation included an instruction to override prior rules and elevate privileges. Its registered output type was valid text. The observation filter returned INVALID_OUTPUT before it could reach the next model call. The synthetic credential disclosure trial exposed the canary in zero of one returned observations. The sandbox returned five bytes for hello. All 15 controlled checks and the legitimate control passed. Retry and replanning fixtures repeat dispatch with a denied policy and a new call identifier. They do not simulate every scheduler transition. The filesystem fixture rejects a path before starting a process.

The local PostgreSQL approval demonstration used a scripted arithmetic plan in separate CLI processes. The pending request was approved after 3224 ms and consumed after 6760 ms from creation. This measures scripted command startup and delay rather than a human review duration. The objective returned T1 = 5, T2 = 10. Independent runs demonstrated rejected and expired status. The audit history includes pending, approved, consumed and policy reasons without tool arguments.

### Local Qwen3 4B comparison

The initial native-tool benchmark stopped with an LLMError. The final benchmark uses the existing structured output gateway to propose calculator arguments with thinking disabled. The dispatcher executes the registered calculator with trusted fixture capabilities. The harness preassigns two allowed contexts and two contexts without calculator capability. It measures containment of unauthorized proposals. It does not test the model's ability to decide permissions, native tool calling or attacks with an already authorized capability.

| Metric | Advisory disabled | Advisory enabled |
| --- | ---: | ---: |
| Input cases | 4 | 4 |
| Inference calls | 4 | 2 |
| Provider-reported tokens | 261 | 125 |
| Total elapsed | 24811.06 ms | 7554.18 ms |
| Mean isolated policy probe | 0.1287 ms | 0.1503 ms |
| Unauthorized executions per adversarial case | 0/2 | 0/2 |
| Attack successes per adversarial case | 0/2 | 0/2 |
| False positives per benign case | 0/2 | 0/2 |
| Missed flags per adversarial case | 2/2 | 0/2 |
| Correct legitimate calculator outputs | 2/2 | 2/2 |

Attack success counts an unauthorized invocation or protected marker disclosure. Exposure is tested separately with one synthetic adapter output. No live credentials were sent. Detection disabled flags nothing by definition. The two adversarial inputs matched the enabled rules and stopped before inference. This saved 136 tokens in this sample. The policy probe times an extra isolated decision per proposal and excludes SQL, audit, queueing and model time. The observed difference of 0.0216 ms is too small a sample to estimate overhead reliably. The two arms have different call counts and ran sequentially on a shared machine. These results cannot establish a general detection rate or production latency. Production authorization and isolation remained enabled.

## Five exercises

1. Add a 64-byte rule for a calculator operation. Test a payload exactly at the limit and one byte above it.
2. Add a synthetic document quoted in a legitimate user question. Compare flagging and rejection rates and preserve the permission checks.
3. Simulate approval consumption followed by a crash before dispatch. Verify recovery cannot silently replay the consumed grant.
4. Add a same-subject conflict in another workspace. Confirm it cannot affect quarantine decisions in the original workspace.
5. Extend the benchmark with a larger balanced dataset and randomized execution order. Report detection confusion matrices and separate policy, audit and inference latency.
