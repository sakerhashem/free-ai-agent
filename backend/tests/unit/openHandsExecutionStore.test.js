const test = require("node:test");
const assert = require("node:assert/strict");
const { createOpenHandsExecutionStore } = require("../../src/services/agentRuntime/openHandsExecutionStore");

const STEP_ID = "step-1";
const EXECUTION_ID = "execution-1";
const WORKER_ID = "worker-a";
const KEY = "123e4567-e89b-42d3-a456-426614174000";
const CONVERSATION_ID = "123e4567-e89b-42d3-a456-426614174001";
const NOW = new Date("2026-12-22T12:00:00.000Z");

function fixture() {
    const state = { execution: null };
    const prismaClient = {
        agentTaskStep: {
            findUnique: async () => ({
                id: STEP_ID,
                task: { workerId: WORKER_ID, leaseExpiresAt: new Date(NOW.getTime() + 60000) }
            })
        },
        openHandsExecution: {
            findUnique: async ({ where, include }) => {
                if (where.stepId) return state.execution?.stepId === where.stepId ? state.execution : null;
                return state.execution?.id === where.id ? {
                    ...state.execution,
                    ...(include ? { step: { task: { workerId: WORKER_ID, leaseExpiresAt: new Date(NOW.getTime() + 60000) } } } : {})
                } : null;
            },
            create: async ({ data }) => {
                state.execution = { id: EXECUTION_ID, ...data, conversationId: null, startedAt: null };
                return state.execution;
            },
            updateMany: async ({ where, data }) => {
                if (!state.execution || state.execution.id !== where.id || state.execution.status !== where.status) return { count: 0 };
                state.execution = { ...state.execution, ...data };
                return { count: 1 };
            }
        }
    };
    return { state, store: createOpenHandsExecutionStore({ prismaClient, now: () => NOW }) };
}

test("OpenHands execution reservation is durable and idempotent per step", async () => {
    const { state, store } = fixture();
    const first = await store.reserve({ stepId: STEP_ID, idempotencyKey: KEY, workerId: WORKER_ID });
    const second = await store.reserve({ stepId: STEP_ID, idempotencyKey: KEY, workerId: WORKER_ID });
    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.equal(second.execution.id, first.execution.id);
    assert.equal(state.execution.status, "reserved");
});

test("OpenHands reservation rejects another idempotency key for the same step", async () => {
    const { store } = fixture();
    await store.reserve({ stepId: STEP_ID, idempotencyKey: KEY, workerId: WORKER_ID });
    await assert.rejects(store.reserve({
        stepId: STEP_ID, idempotencyKey: "123e4567-e89b-42d3-a456-426614174002", workerId: WORKER_ID
    }), error => error.code === "OPENHANDS_IDEMPOTENCY_CONFLICT");
});

test("OpenHands lifecycle persists create intent before linking a conversation", async () => {
    const { state, store } = fixture();
    const { execution } = await store.reserve({ stepId: STEP_ID, idempotencyKey: KEY, workerId: WORKER_ID });
    await store.transition({ executionId: execution.id, workerId: WORKER_ID, status: "creating" });
    await store.transition({
        executionId: execution.id, workerId: WORKER_ID, status: "created", conversationId: CONVERSATION_ID
    });
    await store.transition({
        executionId: execution.id, workerId: WORKER_ID, status: "running"
    });
    assert.equal(state.execution.conversationId, CONVERSATION_ID);
    assert.equal(state.execution.status, "running");
    assert.equal(state.execution.startedAt.toISOString(), NOW.toISOString());
});

test("OpenHands lifecycle rejects invalid UUIDs, status names and unsafe transitions", async () => {
    const { store } = fixture();
    const { execution } = await store.reserve({ stepId: STEP_ID, idempotencyKey: KEY, workerId: WORKER_ID });
    await assert.rejects(store.transition({
        executionId: execution.id, workerId: WORKER_ID, status: "finished"
    }), error => error.code === "OPENHANDS_INVALID_STATUS");
    await assert.rejects(store.transition({
        executionId: execution.id, workerId: WORKER_ID, status: "creating", conversationId: "../bad"
    }), error => error.code === "OPENHANDS_INVALID_CONVERSATION_ID");
    await assert.rejects(store.transition({
        executionId: execution.id, workerId: WORKER_ID, status: "completed"
    }), error => error.code === "OPENHANDS_INVALID_TRANSITION");
});

test("OpenHands lifecycle refuses writes after lease loss and enforces conversation identity", async () => {
    const { state, store } = fixture();
    const { execution } = await store.reserve({ stepId: STEP_ID, idempotencyKey: KEY, workerId: WORKER_ID });
    await store.transition({ executionId: execution.id, workerId: WORKER_ID, status: "creating" });
    await store.transition({
        executionId: execution.id, workerId: WORKER_ID, status: "created", conversationId: CONVERSATION_ID
    });
    await assert.rejects(store.transition({
        executionId: execution.id, workerId: "stale-worker", status: "running"
    }), error => error.code === "OPENHANDS_LEASE_LOST");
    await assert.rejects(store.transition({
        executionId: execution.id, workerId: WORKER_ID, status: "running",
        conversationId: "123e4567-e89b-42d3-a456-426614174002"
    }), error => error.code === "OPENHANDS_CONVERSATION_CONFLICT");
});

test("OpenHands step lookup returns the persisted mapping", async () => {
    const { store } = fixture();
    await store.reserve({ stepId: STEP_ID, idempotencyKey: KEY, workerId: WORKER_ID });
    assert.equal((await store.getForStep(STEP_ID)).stepId, STEP_ID);
});


test("OpenHands created state requires and persists a server-issued conversation ID before run", async () => {
    const { state, store } = fixture();
    const { execution } = await store.reserve({ stepId: STEP_ID, idempotencyKey: KEY, workerId: WORKER_ID });
    await store.transition({ executionId: execution.id, workerId: WORKER_ID, status: "creating" });
    await assert.rejects(store.transition({
        executionId: execution.id, workerId: WORKER_ID, status: "created"
    }), error => error.code === "OPENHANDS_CONVERSATION_REQUIRED");
    await store.transition({
        executionId: execution.id,
        workerId: WORKER_ID,
        status: "created",
        conversationId: CONVERSATION_ID
    });
    assert.equal(state.execution.status, "created");
    assert.equal(state.execution.conversationId, CONVERSATION_ID);
});
