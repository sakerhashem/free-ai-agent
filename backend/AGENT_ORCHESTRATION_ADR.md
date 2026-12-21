# Agent orchestration integration decision

**Status:** Accepted for a staged proof of concept  
**Decision:** Evaluate and integrate LangGraph JS as the orchestration runtime; keep the existing Free AI Agent task platform as the system of record.  
**Secondary candidate:** OpenHands Software Agent SDK, reserved for a later isolated execution/tooling capability.

## Context

The backend is CommonJS Node.js with Express 5 and Prisma/PostgreSQL. It already contains:

- Persistent `AgentTask` and `AgentTaskStep` records.
- A standalone worker with bounded concurrency, task leases, heartbeats, retries, backoff, and graceful shutdown.
- A planner that validates a strict tool allowlist and step dependencies.
- Tool input validation and safe read-only web research tools.
- Provider discovery, benchmark-based model selection, cooldowns, and fallback.
- Final-report generation, source/claim validation, evidence signing, and regression tests.

These are valuable product capabilities and must not be replaced by a framework migration.

## Candidate assessment

### LangGraph JS — first integration candidate

LangGraph is a low-level JavaScript/TypeScript orchestration runtime. Its graph model supports deterministic and model-driven nodes, branching, durable checkpoints, streaming, and human-in-the-loop interrupts. It can be used without adopting LangChain's model abstractions.

Why it fits:

- Same Node.js runtime as the existing backend.
- Can call the existing planner, model router, and validated tools.
- Explicit graph transitions can represent research, analysis, verification, repair, approval, and finalization.
- It can be introduced behind the current worker boundary without changing the public task API.

### OpenHands Software Agent SDK — later candidate

OpenHands provides a Python SDK and an Agent Server, with tools and isolated workspaces. It is a stronger candidate for future computer-use, terminal, file-editing, and sandboxed execution capabilities, but it introduces a separate runtime and service boundary.

Do not add OpenHands to the production backend in this first integration.

## Architecture decision

Keep these responsibilities in Free AI Agent:

| Responsibility | System of record |
| --- | --- |
| Users, projects, tasks, steps, approvals, events, attachments, reports | Existing Prisma/PostgreSQL schema |
| Task scheduling, worker ownership, leases, heartbeats, retries and backoff | Existing task worker |
| Provider discovery, model availability, benchmarks, model selection and cooldowns | Existing model services |
| Tool allowlist, validation, network restrictions and authorization | Existing tool services |
| Report validation, claim evidence, signing and final task status | Existing report services |

LangGraph will be an orchestration layer invoked by the existing worker. It must not independently claim tasks, schedule retries, mutate task ownership, or bypass the safe tool registry.

### First proof-of-concept boundary

The first spike should orchestrate one bounded task execution cycle using existing services:

1. Load the task and its persisted step state from Prisma.
2. Build graph state from the task ID, current step IDs, prior completed outputs, and execution metadata.
3. Select only steps whose dependencies are satisfied.
4. Invoke existing validated execution functions; do not expose arbitrary shell, filesystem, HTTP, or browser access.
5. Persist step results and task events through the existing services.
6. Route transient provider/tool failures to the existing retry/defer policy.
7. Route approval-required work to the existing approval state.
8. Return control to the existing worker for lease renewal, task release, and scheduling.

For the first spike, Prisma task/step records remain the durable recovery boundary. A graph invocation must be bounded and restartable from persisted task state. Do not introduce a second checkpoint database or a second source of truth. If node-level checkpointing proves necessary, evaluate a Prisma-backed LangGraph checkpointer as a separate design step.

## Non-goals for the first spike

- No replacement of Prisma models or task API.
- No replacement of worker leases, heartbeats, retries, or scheduling.
- No automatic worker activation or production rollout.
- No arbitrary tool execution or unrestricted computer use.
- No OpenHands service deployment yet.
- No changes to existing production tasks or their attempt counters.
- No weakening of source validation, claim validation, report signing, or approval requirements.

## Integration sequence

### Phase A — compatibility and adapter

- [x] Confirm the CI runtime is Node.js 22 and verify the LangGraph package publishes a CommonJS export in addition to ESM.
- [x] Add an injectable execution-runtime adapter; the legacy executor remains the default.
- [x] Wire the worker through the adapter and expose the selected runtime in worker state/logging.
- [x] Add unit tests for the disabled default, explicit opt-in, graph reuse, invalid task IDs, and missing-package recovery.
- [x] Add LangGraph JS and its peer dependencies as pinned backend dependencies, with the lockfile generated by npm.
- [x] Add a CI test that imports the installed LangGraph package, compiles the graph, and invokes it through the adapter.
- [x] Replace the single-node adapter with a bounded lifecycle graph: load persisted task, execute the existing guarded task cycle, then reconcile persisted state.
- [x] Decompose guarded execution into persisted-step selection/execution and report-finalization graph nodes while retaining service-owned validation, leases, retries, and persistence.

`ENABLE_LANGGRAPH_TASK_RUNTIME` defaults to disabled, and the graph module is loaded only when explicitly enabled. The pinned dependency and real-package API test are in place. The first lifecycle graph now loads task state, short-circuits missing/cancelled tasks, delegates execution to the existing guarded service, and reloads persisted state. The graph now controls persisted-step selection/iteration, delegates each step to the lease-fenced service, and routes report finalization through a dedicated graph node. Validation, tool execution, signing, persistence, leases, and retries remain service-owned. The feature flag remains disabled by default; do not enable it until isolated integration and recovery tests are complete.

### Phase B — isolated integration test

- Use a dedicated test database/task fixture and an explicit task ID filter.
- Test success, transient deferral, lease loss, dependency blocking, approval pause, cancellation, and restart/recovery.
- Assert that completed steps are not repeated and attempt counters are not consumed by transient deferrals.
- Run the full backend and frontend CI suites.

### Phase C — controlled rollout

- Enable only for a newly created test task, never for existing production tasks.
- Compare outputs, persisted state transitions, and recovery behavior with the current executor.
- Keep a feature-flag rollback path to the existing execution service.
- Enable more task categories only after the isolated test is stable.

### Phase D — OpenHands evaluation

The detailed service boundary, security requirements, persistence protocol, phased proof of concept, and upstream references are maintained in [OPENHANDS_INTEGRATION_PLAN.md](./OPENHANDS_INTEGRATION_PLAN.md). OpenHands remains a separate, opt-in execution service; it is not deployed or enabled by this ADR.

## Acceptance criteria

The LangGraph spike is acceptable only if:

- Existing API contracts and Prisma task records remain compatible.
- Existing provider selection and fallback are reused.
- Only registered safe tools can execute.
- The worker remains the sole owner of task leases and retries.
- Restart/recovery does not duplicate completed steps.
- Approval, cancellation, and task ownership checks remain enforced.
- All existing tests pass, with new isolated tests covering the graph path.
- The feature flag defaults to off and no production task is migrated or re-run.

## References

- LangGraph JS: https://github.com/langchain-ai/langgraphjs
- LangGraph JS documentation: https://docs.langchain.com/oss/javascript/langgraph/overview
- LangGraph persistence: https://docs.langchain.com/oss/javascript/langgraph/persistence
- LangGraph interrupts: https://docs.langchain.com/oss/javascript/langgraph/interrupts
- OpenHands Software Agent SDK: https://github.com/OpenHands/software-agent-sdk
- OpenHands integration plan: [OPENHANDS_INTEGRATION_PLAN.md](./OPENHANDS_INTEGRATION_PLAN.md)
