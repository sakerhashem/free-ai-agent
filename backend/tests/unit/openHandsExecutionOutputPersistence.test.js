const test = require("node:test");
const assert = require("node:assert/strict");
const { createOpenHandsExecutionStore } = require("../../src/services/agentRuntime/openHandsExecutionStore");
const { createOpenHandsExecutionRunner } = require("../../src/services/agentRuntime/openHandsExecutionRunner");

const TASK_ID = "123e4567-e89b-42d3-a456-426614174000";
const STEP_ID = "123e4567-e89b-42d3-a456-426614174001";
const CONVERSATION_ID = "123e4567-e89b-42d3-a456-426614174002";
const EXECUTION_ID = "123e4567-e89b-42d3-a456-426614174003";
const WORKER_ID = "worker-openhands-test";
const KEY = STEP_ID;
const RESPONSE = "The generated workspace result is ready.";

function fixture({ existing = null, finalResponse = RESPONSE } = {}) {
    const state = {
        execution: existing ? { ...existing } : null,
        calls: [],
        remoteStatuses: ["idle", "finished"]
    };
    const lease = () => ({
        workerId: WORKER_ID,
        leaseExpiresAt: new Date(Date.now() + 120000)
    });
    const prismaClient = {
        agentTaskStep: {
            findUnique: async () => ({ id: STEP_ID, task: lease() })
        },
        openHandsExecution: {
            findUnique: async ({ where, include }) => {
                if (where.stepId) {
                    return state.execution?.stepId === where.stepId ? { ...state.execution } : null;
                }
                if (where.id !== state.execution?.id) return null;
                return {
                    ...state.execution,
                    ...(include ? { step: { task: lease() } } : {})
                };
            },
            create: async ({ data }) => {
                state.execution = {
                    id: EXECUTION_ID,
                    ...data,
                    conversationId: null,
                    output: null,
                    startedAt: null
                };
                return { ...state.execution };
            },
            updateMany: async ({ where, data }) => {
                if (!state.execution ||
                    state.execution.id !== where.id ||
                    state.execution.status !== where.status ||
                    lease().workerId !== WORKER_ID ||
                    lease().leaseExpiresAt <= new Date()) {
                    return { count: 0 };
                }
                state.execution = { ...state.execution, ...data };
                return { count: 1 };
            }
        }
    };
    const store = createOpenHandsExecutionStore({ prismaClient });
    const client = {
        getServerInfo: async () => {
            state.calls.push("server_info");
            return { data: { available_conversation_runtimes: ["docker"] } };
        },
        startConversation: async () => {
            state.calls.push("create");
            return { data: { id: CONVERSATION_ID } };
        },
        runConversation: async () => {
            state.calls.push("run");
            return { data: { ok: true } };
        },
        getConversation: async () => {
            state.calls.push("get_conversation");
            const status = state.remoteStatuses.length > 1
                ? state.remoteStatuses.shift()
                : state.remoteStatuses[0];
            return { data: { execution_status: status } };
        },
        getFinalResponse: async () => {
            state.calls.push("get_final_response");
            return { data: { response: finalResponse } };
        },
        interruptConversation: async () => ({ data: { ok: true } }),
        respondToConfirmation: async () => ({ data: { ok: true } })
    };
    const runner = createOpenHandsExecutionRunner({
        client,
        store,
        mapper: { mapTaskStep: () => ({ conversation_runtime: "docker" }) },
        pollIntervalMs: 250,
        maxExecutionMs: 1000,
        sleep: async () => {},
        createHeartbeat: ({ renewLease }) => {
            let lost = false;
            const controller = new AbortController();
            return {
                start: async () => {
                    const result = await renewLease();
                    if (result !== true && result?.owned !== true) {
                        lost = true;
                        controller.abort();
                        const error = new Error("lease lost");
                        error.code = "TASK_LEASE_LOST";
                        throw error;
                    }
                },
                stop: async () => {},
                assertOwned: () => {
                    if (lost) {
                        const error = new Error("lease lost");
                        error.code = "TASK_LEASE_LOST";
                        throw error;
                    }
                },
                get signal() { return controller.signal; },
                get lost() { return lost; }
            };
        }
    });
    return { state, store, runner };
}

test("runner durably caches completed output and replays it after a task-output write interruption", async () => {
    const { state, runner } = fixture();
    const context = {
        task: {
            id: TASK_ID,
            title: "Generate a workspace file",
            plan: { taskClassification: { category: "software_development" } }
        },
        step: {
            id: STEP_ID,
            stepNumber: 1,
            toolName: "workspace_command",
            description: "Create a harmless marker file."
        },
        workerId: WORKER_ID,
        renewLease: async () => true
    };

    const first = await runner.run(context);
    assert.equal(first.kind, "completed");
    assert.deepEqual(first.output, { response: RESPONSE });
    assert.equal(state.execution.status, "completed");
    assert.deepEqual(state.execution.output, { response: RESPONSE });

    // Simulate a process restart after OpenHands completed but before the task
    // service persisted AgentTaskStep.output.
    const replay = await runner.run(context);
    assert.equal(replay.kind, "completed");
    assert.equal(replay.alreadyTerminal, true);
    assert.deepEqual(replay.output, { response: RESPONSE });
    assert.equal(state.calls.filter(call => call === "create").length, 1);
    assert.equal(state.calls.filter(call => call === "run").length, 1);
    assert.equal(state.calls.filter(call => call === "get_final_response").length, 1);
});

test("runner can backfill a completed legacy execution that has a conversation but no cached output", async () => {
    const existing = {
        id: EXECUTION_ID,
        stepId: STEP_ID,
        idempotencyKey: KEY,
        conversationId: CONVERSATION_ID,
        status: "completed",
        output: null
    };
    const { state, runner } = fixture({ existing });
    const result = await runner.run({
        task: {
            id: TASK_ID,
            title: "Generate a workspace file",
            plan: { taskClassification: { category: "software_development" } }
        },
        step: {
            id: STEP_ID,
            stepNumber: 1,
            toolName: "workspace_command",
            description: "Create a harmless marker file."
        },
        workerId: WORKER_ID,
        renewLease: async () => true
    });

    assert.equal(result.kind, "completed");
    assert.deepEqual(result.output, { response: RESPONSE });
    assert.deepEqual(state.execution.output, { response: RESPONSE });
    assert.equal(state.calls.includes("create"), false);
    assert.equal(state.calls.includes("run"), false);
    assert.equal(state.calls.filter(call => call === "get_final_response").length, 1);
});

test("store requires a bounded non-empty response before transitioning to completed", async () => {
    const { store } = fixture();
    const reservation = await store.reserve({
        stepId: STEP_ID,
        idempotencyKey: KEY,
        workerId: WORKER_ID
    });
    await store.transition({
        executionId: reservation.execution.id,
        workerId: WORKER_ID,
        status: "creating"
    });
    await store.transition({
        executionId: reservation.execution.id,
        workerId: WORKER_ID,
        status: "created",
        conversationId: CONVERSATION_ID
    });
    await store.transition({
        executionId: reservation.execution.id,
        workerId: WORKER_ID,
        status: "running"
    });

    await assert.rejects(
        store.transition({
            executionId: reservation.execution.id,
            workerId: WORKER_ID,
            status: "completed"
        }),
        error => error.code === "OPENHANDS_OUTPUT_REQUIRED"
    );
    await assert.rejects(
        store.transition({
            executionId: reservation.execution.id,
            workerId: WORKER_ID,
            status: "completed",
            output: { response: " " }
        }),
        error => error.code === "OPENHANDS_INVALID_OUTPUT"
    );
    await assert.rejects(
        store.transition({
            executionId: reservation.execution.id,
            workerId: WORKER_ID,
            status: "completed",
            output: { response: "x".repeat(20 * 1024 + 1) }
        }),
        error => error.code === "OPENHANDS_INVALID_OUTPUT"
    );
    await assert.rejects(
        store.transition({
            executionId: reservation.execution.id,
            workerId: WORKER_ID,
            status: "completed",
            output: { response: RESPONSE, extra: "not allowed" }
        }),
        error => error.code === "OPENHANDS_INVALID_OUTPUT"
    );
});

test("completed output is immutable and only the active lease owner can backfill it", async () => {
    const { store } = fixture();
    const reservation = await store.reserve({
        stepId: STEP_ID,
        idempotencyKey: KEY,
        workerId: WORKER_ID
    });
    await store.transition({
        executionId: reservation.execution.id,
        workerId: WORKER_ID,
        status: "creating"
    });
    await store.transition({
        executionId: reservation.execution.id,
        workerId: WORKER_ID,
        status: "created",
        conversationId: CONVERSATION_ID
    });
    await store.transition({
        executionId: reservation.execution.id,
        workerId: WORKER_ID,
        status: "running"
    });
    await store.transition({
        executionId: reservation.execution.id,
        workerId: WORKER_ID,
        status: "completed",
        output: { response: RESPONSE }
    });
    await assert.rejects(
        store.transition({
            executionId: reservation.execution.id,
            workerId: WORKER_ID,
            status: "completed",
            output: { response: "A conflicting response." }
        }),
        error => error.code === "OPENHANDS_OUTPUT_CONFLICT"
    );
    await assert.rejects(
        store.transition({
            executionId: reservation.execution.id,
            workerId: "stale-worker",
            status: "completed",
            output: { response: RESPONSE }
        }),
        error => error.code === "OPENHANDS_LEASE_LOST"
    );
});
