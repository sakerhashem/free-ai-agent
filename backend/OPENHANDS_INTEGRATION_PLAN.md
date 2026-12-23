# OpenHands integration plan

**Status:** Proposed architecture for a non-production proof of concept  
**Decision owner:** Free AI Agent backend  
**Related decision:** [Agent orchestration ADR](./AGENT_ORCHESTRATION_ADR.md)

## 1. Why OpenHands, and where it fits

The OpenHands Software Agent SDK is a software-agent runtime, not a replacement for the Free AI Agent task platform or a general-purpose web-research engine.

Use it only for task steps that genuinely require a controlled software workspace, such as:
- creating or editing files in a task workspace;
- running bounded development or data-processing commands;
- operating tools that require a sandboxed terminal or workspace.

Keep ordinary web research on the existing validated `web_search`, `web_extract`, and `analyze_text` tools. Do not route every task through OpenHands.

The upstream SDK currently provides Python, TypeScript, and REST APIs. Its Agent Server exposes HTTP and WebSocket APIs and can separate the application backend from the agent runtime. Remote workspaces can use Docker or other supported workspace implementations. See the upstream references below.

## 2. Target topology

```text
Existing Node.js worker
  -> LangGraph task graph
    -> existing task/step validation and approval gates
      -> OpenHands adapter (Node.js HTTP client)
        -> private OpenHands Agent Server (Python)
          -> one isolated workspace per approved execution
```

Ownership remains unchanged:

| Concern | Owner |
| --- | --- |
| Task identity, plan, step status, approvals, events, final report | Free AI Agent / Prisma |
| Scheduling, leases, heartbeats, retries, cancellation | Existing task worker and execution service |
| Graph routing and orchestration | LangGraph JS |
| Workspace-scoped software-agent actions | OpenHands |
| Tool permissions, network policy, approval decision | Free AI Agent policy layer |

OpenHands must not create or schedule Free AI Agent tasks, own task leases, update Prisma task status, or decide that a Free AI Agent task is complete.

## 3. Service boundary

The first integration should use the OpenHands Agent Server API rather than embedding the Python SDK inside the Node.js backend.

The Node adapter should expose a narrow internal interface, independent of upstream endpoint details:

- `startExecution({ taskId, stepId, instructions, workspaceProfile })`
- `getExecution(executionId)`
- `cancelExecution(executionId)`
- `healthCheck()`

The adapter must:
- use a configured private base URL and a server-side API key;
- apply connection and overall execution timeouts;
- validate request and response schemas and cap response/event sizes;
- map upstream states into a small allowlisted set of internal states;
- treat network errors and server failures as transient only through the existing retry policy;
- return structured artifacts and a concise result, not arbitrary server internals;
- never accept a caller-supplied server URL, shell command, workspace path, or credential.

Do not assume exact upstream REST paths or payloads in the adapter until they are verified against the pinned Agent Server version's OpenAPI schema.

## 4. Isolation and security requirements

The Agent Server must not be exposed as an unauthenticated public service.

Required before any real execution:
- Run Agent Server on a private network, not on the public application API.
- Configure `OH_SESSION_API_KEYS_0` (or the documented equivalent) and send it only in `X-Session-API-Key`.
- Configure a stable, secret `OH_SECRET_KEY`; keep it out of source control and logs.
- Use an isolated Docker-backed workspace for each execution; do not use the Agent Server host's local workspace for untrusted task content.
- Set CPU, memory, disk, process, wall-clock, and output-size limits.
- Deny host mounts, Docker socket access, privileged containers, and ambient backend credentials.
- Restrict outbound network access to explicitly approved destinations; do not allow arbitrary internal/private-network access or cloud metadata endpoints.
- Pass only task-scoped, short-lived credentials when strictly required; never pass provider master keys or the Free AI Agent database URL into a workspace.
- Require explicit Free AI Agent approval before consequential external actions, publishing, account changes, purchases, or deletion.
- Record an auditable execution ID and correlate it with the existing task ID and step ID.

A container is not automatically a sufficient security boundary. The deployment must be reviewed for container hardening, network policy, resource limits, and isolation between concurrent workspaces.

## 5. Persistence, retries, and recovery

Prisma remains the durable source of truth. Before enabling the adapter, use the durable `OpenHandsExecution` mapping between a Free AI Agent step and its OpenHands conversation ID. A worker restart must load this record and reconcile the same upstream conversation rather than unknowingly launch a duplicate.

Required behavior:
- Reserve one unique execution record per step and persist the `creating` intent before making an upstream create request. Persist the returned conversation UUID before starting its run.
- Treat a create timeout with no known conversation UUID as `unknown`; do not automatically create a second conversation because the pinned API does not yet provide a verified idempotency key.
- Make start requests idempotent using a stable task/step execution key where the pinned API supports it; otherwise implement a guarded create-and-reconcile protocol.
- Reconcile an existing upstream execution before starting a replacement after a timeout or worker restart.
- Do not mark a step completed until the existing service validates and persists its output.
- On cancellation or lease loss, stop or safely detach the upstream execution and prevent stale results from being committed.
- Keep attempt counters and retry scheduling under the existing service.
- Store only bounded, validated output and artifact references in Prisma; large files need an explicit storage design.

No second task database or LangGraph checkpoint database is introduced in this phase.

## 6. Phased implementation

### Phase 0 — architecture and compatibility (this document)
- [x] Confirm the upstream SDK supports Python, TypeScript, and REST integration.
- [x] Confirm Agent Server provides HTTP/WebSocket separation and API-key authentication.
- [x] Define ownership, isolation, persistence, and approval boundaries.
- [x] Pin the initial compatibility target to OpenHands Software Agent SDK / Agent Server **v1.73.1**, tag commit `4193e0421bc7cc2de24375888e46ff2985fbf751`. The Agent Server package declares version `1.73.1`. This is a contract target for the adapter and local POC, not a production deployment decision.
- [x] Capture and review the generated Agent Server request/response schemas from the exact v1.73.1 tagged TypeScript contract before shaping the create/run payload.
- [ ] Verify the matching published container image, license, and supported Docker workspace configuration before running the local POC.
- [ ] Select a hosting environment that supports isolated Docker workspaces; do not assume the existing Render backend can host Docker workloads.

### Pinned v1.73.1 API surface verified from tagged source

The following routes are present in the tagged Agent Server source and are candidates for the narrow adapter contract:

| Purpose | HTTP route | Contract notes |
| --- | --- | --- |
| Health / readiness / server information | `GET /health`, `GET /ready`, `GET /server_info` | Existing Node client supports these probes. |
| Create a conversation | `POST /api/conversations` | Creates or resumes a conversation; exact body must come from the pinned OpenAPI schema. |
| Read conversation state | `GET /api/conversations/{conversation_id}` | Use only a validated server-issued UUID. |
| Read final response | `GET /api/conversations/{conversation_id}/agent_final_response` | A final response alone is not proof that Free AI Agent may mark its step complete. |
| Interrupt execution | `POST /api/conversations/{conversation_id}/interrupt` | Stops an in-flight request and pauses the conversation; distinct from graceful pause. |
| Pause after current step | `POST /api/conversations/{conversation_id}/pause` | Does not immediately interrupt the in-flight request. |
| Start/resume a run | `POST /api/conversations/{conversation_id}/run` | Exact payload and execution semantics must be taken from the pinned OpenAPI schema. |

All `/api/*` routes require the configured session API key when authentication is enabled. Keep the key in the `X-Session-API-Key` header; never send it to the workspace or browser. The public API documentation describes this authentication boundary.

### Docker image and lifecycle adapter milestone

- The v1.73.1 Agent Server image tag is `ghcr.io/openhands/agent-server:1.73.1-python`, also used as the canonical image in the OpenHands Cloud chart.
- For the local proof of concept, use the pinned `openhands-workspace` SDK `DockerWorkspace` to launch a disposable Agent Server container from `ghcr.io/openhands/agent-server:1.73.1-python`. The SDK uses the developer machine's Docker daemon to create the container; set `public=False`, pass no host volumes, and forward no environment variables. The container's working directory is `/workspace`; do not mount the Free AI Agent repository, home directory, Docker socket, or application secrets into it. The local SDK process itself has powerful Docker-daemon access, so this harness is for a trusted developer workstation only. The smoke test does not yet prove egress filtering, resource quotas, or full container hardening.
- Configure a dedicated session API key. The Node backend sends it only as `X-Session-API-Key`; the LLM provider credential is a separate, narrowly scoped value in the conversation's agent configuration.
- The Node client now has an explicit lifecycle allowlist: create conversation, read conversation/final response, start run, pause, and interrupt. Conversation IDs must be UUIDs; create payloads must select exactly one agent source, use the fixed container-local workspace `/workspace`, and stay below 64 KB. The capability mapper now requires `OPENHANDS_AGENT_PROFILE_ID` to be the UUID of a server-preconfigured Agent Profile with a usable LLM profile; it no longer sends the invalid/minimal inline `agent_settings` placeholder. Its create payload uses the pinned v1.73.1 contract: `agent_profile_id`, `workspace: { kind: "LocalWorkspace", working_dir: "/workspace" }`, `conversation_runtime: "docker"`, bounded `max_iterations: 8`, `AlwaysConfirm`, and an initial message with `run: false` so create and run remain separate operations. The exact `/workspace` path is important: the Docker conversation router treats another incoming working directory as a host path to mount. Each task step gets its own conversation/container, so the Node backend must never send a fabricated host path such as `/workspace/tasks/...`. It permits only classified software-development tasks with the explicitly approved `workspace_edit` or `workspace_command` step tools. Task instructions are bounded and redacted; attachments and caller-supplied credentials/profile settings are never forwarded. The Agent Server deployment must itself provide Docker-backed conversation isolation, server-enforced resource/network limits, and a preconfigured profile; the Node backend receives no Docker socket or host mount. Runtime status now reports whether the Agent Profile is configured but still hard-blocks execution. The mapper is not connected to the worker. A durable `OpenHandsExecution` table reserves one mapping per task step and stores the idempotency key, conversation UUID, allowlisted lifecycle state, sync/error metadata, and timestamps. State changes are fenced against the current worker ID and unexpired task lease. A create request must first move the record to `creating`; ambiguous create outcomes are retained as `unknown` and must be reconciled manually or by a future verified lookup flow, never blindly recreated. This persistence layer is not connected to the worker and does not call the Agent Server.
- Creating a conversation and starting its run are separate operations. The adapter does not automatically start work when a conversation is created.
- The client and runner are not wired into the task worker. The standalone runner stores its bounded final response in the durable `OpenHandsExecution.output` field as part of the completed-state transition and can replay that response after a worker interruption. It still does not persist `AgentTaskStep.output`, sign reports, or change task status.

### Phase 1 — adapter contract tests, no live agent
- [x] Add a Prisma `OpenHandsExecution` record with unique step, idempotency key, and conversation ID constraints.
- [x] Add a lease-fenced persistence store with allowlisted lifecycle states, idempotent reservation, conflict detection, and recovery-safe `unknown` state.
- [x] Add unit tests for reservation, duplicate requests, lifecycle transitions, conversation identity, and lease loss.
- [x] Add a read-only runtime status endpoint that never exposes configuration values and hard-blocks execution in this phase.
- [x] Show the prepared/disabled OpenHands state in the task frontend without implying that an agent is running.
- [x] Add a standalone OpenHands execution runner that is not registered with the worker or task-tool registry. It uses an injected Agent Server client, durable store, capability mapper, and lease-heartbeat callback.
- [x] Verify `/server_info` advertises the Docker runtime before reserving work; poll the pinned `execution_status` values (`idle`, `running`, `paused`, `waiting_for_confirmation`, `finished`, `error`, `stuck`, `deleting`) with bounded intervals and an overall execution limit.
- [x] Persist a separate `created` state and the server-issued conversation UUID before `POST /run`; the existing Prisma status column is a string, so this state addition needs no schema migration.
- [x] Reconcile a known conversation after worker restart; use the stable task-step UUID as the reservation idempotency key. A `creating`/`unknown` row without a conversation ID never triggers a second create request.
- [x] Return approval-required for paused/confirmation states, bound final-response size, interrupt on task cancellation or execution timeout, and fence transitions around upstream calls.
- [x] Keep the task lease alive via the injected worker/task-fenced renewal callback. The heartbeat renews immediately and every 20 seconds by default; loss aborts requests and prevents subsequent state writes.
- [x] Add mock-client tests for create/run ordering, recovery, duplicate-create prevention, confirmation, cancellation, lease loss, and invalid final output. Existing client tests cover authentication headers, response limits, timeouts, and upstream error mapping.
- [x] Persist the validated, bounded final response with the durable OpenHands completion state and replay it on a later invocation if task-step output persistence was interrupted.
- [x] Add no new task tool to the production allowlist; keep all existing task execution on the current tools.

### Phase 2 — isolated local proof of concept
- [x] Add a local smoke-test harness pinned to `openhands-workspace`, SDK, Agent Server package, and image v1.73.1; it launches a disposable DockerWorkspace with `public=False`, no host mounts, and no forwarded environment variables.
- [x] Run the local smoke test on a developer machine with Docker Desktop and record the actual result in [`openhands-poc/SMOKE_TEST_RESULTS.md`](./openhands-poc/SMOKE_TEST_RESULTS.md): Windows x64, Python 3.14.11, Docker Desktop 4.103.0 / Engine 29.10.2; Agent Server health HTTP 200; harmless `/workspace` command exit code 0; expected marker output; SDK context-manager cleanup completed. This confirms only the stated local smoke-test scope, not hardening, quotas, egress policy, restart recovery, or worker integration.
- [ ] Verify container cleanup, restart behavior, resource quotas, and outbound-network restrictions.
- [ ] Use a dedicated test task and an explicit task/step ID allowlist.
- [ ] Start with a harmless file-generation task in a disposable workspace.
- [ ] Verify restart reconciliation, duplicate-start prevention, cancellation, output limits, and cleanup.
- [ ] Confirm no host files, production credentials, or unrestricted network access are available to the workspace.

### Phase 3 — controlled integration
- [ ] Add one explicitly gated OpenHands-backed step type.
- [ ] Keep the feature flag off by default and restrict it to newly created test tasks.
- [ ] Keep Prisma, the worker, approval policy, report validation, and retries authoritative.
- [ ] Compare failure/recovery behavior with the existing execution path before expanding scope.

### Phase 4 — production evaluation
- [ ] Complete threat modelling, operational monitoring, resource/cost estimates, and incident/revocation procedures.
- [ ] Obtain explicit approval before deploying or enabling any production execution.
- [ ] Roll out only to a narrow task category with a tested kill switch.

## 7. Explicit non-goals

- No OpenHands Agent Server deployment or worker execution is enabled by this runner milestone. The runner is a standalone module and is not reachable through the worker, API, or task-tool registry.
- No automatic worker startup or production feature-flag change.
- No arbitrary shell, browser, filesystem, or network tool exposed to normal tasks.
- No replacement of the existing planner, worker, Prisma models, tool registry, report pipeline, or provider router.
- No execution or retry of existing production tasks.
- No use of OpenHands as a general web-research substitute.

## 8. Upstream references

- OpenHands Software Agent SDK: https://github.com/OpenHands/software-agent-sdk
- SDK documentation: https://docs.openhands.dev/sdk
- Agent Server architecture and security: https://docs.openhands.dev/sdk/arch/agent-server
- Agent Server API documentation is exposed by the pinned server at `/docs`; verify the OpenAPI contract against the exact release before implementing the adapter.
- Docker sandbox guide: https://docs.openhands.dev/sdk/guides/agent-server/docker-sandbox
