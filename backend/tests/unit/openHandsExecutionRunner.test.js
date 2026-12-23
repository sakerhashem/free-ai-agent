const test = require("node:test");
const assert = require("node:assert/strict");
const { createOpenHandsExecutionRunner } = require("../../src/services/agentRuntime/openHandsExecutionRunner");

const TASK_ID = "123e4567-e89b-42d3-a456-426614174000";
const STEP_ID = "123e4567-e89b-42d3-a456-426614174001";
const CONVERSATION_ID = "123e4567-e89b-42d3-a456-426614174002";
const WORKER_ID = "worker-a";
const TASK = {
    id: TASK_ID,
    title: "Test task",
    plan: { taskClassification: { category: "software_development" } }
};
const STEP = {
    id: STEP_ID,
    toolName: "workspace_command",
    description: "Create a harmless marker file."
};
const PAYLOAD = {
    conversation_runtime: "docker",
    workspace: { kind: "LocalWorkspace", working_dir: "/workspace" }
};

function fixture({ existing = null, remoteStatuses = ["idle", "running", "finished"], serverRuntimes = ["local", "docker"], finalResponse = "Created marker file.", failCreate = null, failRun = null, failCreatedTransition = false, cancel = false, competingCreate = false, leaseResults = [true] } = {}) {
    const state = {
        execution: existing ? { id: "execution-1", stepId: STEP_ID, idempotencyKey: STEP_ID, conversationId: existing.conversationId || null, status: existing.status, lastErrorCode: existing.lastErrorCode || null } : null,
        calls: [],
        remoteStatuses: [...remoteStatuses],
        transitions: [],
        leaseResults: [...leaseResults],
        serverRuntimes: [...serverRuntimes]
    };
    const store = {
        getForStep: async () => state.execution,
        reserve: async ({ stepId, idempotencyKey }) => {
            state.calls.push(["reserve", stepId, idempotencyKey]);
            if (!state.execution) {
                state.execution = { id: "execution-1", stepId, idempotencyKey, conversationId: null, status: "reserved" };
            }
            return { created: true, execution: state.execution };
        },
        transition: async input => {
            state.calls.push(["transition", input.status, input.conversationId || null]);
            state.transitions.push(input.status);
            if (input.status === "created" && failCreatedTransition) {
                throw Object.assign(new Error("persistence unavailable"), { code: "DATABASE_WRITE_FAILED" });
            }
            if (input.status === "creating" && competingCreate && state.execution.status === "reserved") {
                state.execution = { ...state.execution, status: "creating" };
                return { changed: false, execution: state.execution };
            }
            state.execution = {
                ...state.execution,
                status: input.status,
                ...(input.conversationId ? { conversationId: input.conversationId } : {}),
                ...(input.errorCode ? { lastErrorCode: input.errorCode } : {})
            };
            return { changed: true, execution: state.execution };
        }
    };
    const client = {
        getServerInfo: async options => {
            state.calls.push(["server-info", options?.signal instanceof AbortSignal]);
            return { data: { available_conversation_runtimes: state.serverRuntimes } };
        },
        startConversation: async (payload, options) => {
            state.calls.push(["create", payload, options?.signal instanceof AbortSignal]);
            if (failCreate) throw failCreate;
            return { data: { id: CONVERSATION_ID } };
        },
        runConversation: async (id, options) => {
            state.calls.push(["run", id, options?.signal instanceof AbortSignal]);
            if (failRun) throw failRun;
            return { data: { ok: true } };
        },
        getConversation: async (id, options) => {
            state.calls.push(["get", id, options?.signal instanceof AbortSignal]);
            const status = state.remoteStatuses.length > 1
                ? state.remoteStatuses.shift()
                : state.remoteStatuses[0];
            return { data: { id, execution_status: status } };
        },
        getFinalResponse: async (id, options) => {
            state.calls.push(["final", id, options?.signal instanceof AbortSignal]);
            return { data: { response: finalResponse } };
        },
        interruptConversation: async (id, options) => {
            state.calls.push(["interrupt", id, options?.signal instanceof AbortSignal]);
            return { data: { ok: true } };
        },
        respondToConfirmation: async (id, accept, reason, options) => {
            state.calls.push(["confirm", id, accept, reason, options?.signal instanceof AbortSignal]);
            return { data: { ok: true } };
        }
    };
    const runner = createOpenHandsExecutionRunner({
        client,
        store,
        mapper: { mapTaskStep: () => PAYLOAD },
        pollIntervalMs: 250,
        maxExecutionMs: 1000,
        sleep: async () => {},
        createHeartbeat: ({ renewLease }) => {
            let lost = false;
            const controller = new AbortController();
            return {
                start: async () => {
                    const renewed = await renewLease();
                    if (renewed !== true && renewed?.owned !== true) {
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
    return { runner, state };
}

test("runner creates, persists the conversation ID, runs, polls and returns a bounded final response", async () => {
    const { runner, state } = fixture();
    const result = await runner.run({
        task: TASK,
        step: STEP,
        workerId: WORKER_ID,
        renewLease: async () => true
    });
    assert.equal(result.kind, "completed");
    assert.equal(result.conversationId, CONVERSATION_ID);
    assert.deepEqual(result.output, { response: "Created marker file." });
    assert.deepEqual(state.transitions.slice(0, 3), ["creating", "created", "running"]);
    const createdAt = state.calls.findIndex(call => call[0] === "create");
    const linkedAt = state.calls.findIndex(call => call[0] === "transition" && call[1] === "created");
    const runAt = state.calls.findIndex(call => call[0] === "run");
    assert.ok(createdAt < linkedAt && linkedAt < runAt, "persist the server conversation ID before starting its run");
});

test("runner reconciles a persisted running conversation without creating a duplicate", async () => {
    const { runner, state } = fixture({
        existing: { status: "running", conversationId: CONVERSATION_ID },
        remoteStatuses: ["running", "finished"]
    });
    const result = await runner.run({
        task: TASK,
        step: STEP,
        workerId: WORKER_ID,
        renewLease: async () => true
    });
    assert.equal(result.kind, "completed");
    assert.equal(state.calls.some(call => call[0] === "create"), false);
    assert.equal(state.calls.some(call => call[0] === "run"), false);
});

test("runner resumes the same persisted conversation after an ambiguous run when server reports idle", async () => {
    const { runner, state } = fixture({
        existing: { status: "unknown", conversationId: CONVERSATION_ID },
        remoteStatuses: ["idle", "running", "finished"]
    });
    const result = await runner.run({
        task: TASK,
        step: STEP,
        workerId: WORKER_ID,
        renewLease: async () => true
    });
    assert.equal(result.kind, "completed");
    assert.equal(state.calls.filter(call => call[0] === "create").length, 0);
    assert.equal(state.calls.filter(call => call[0] === "run").length, 1);
});

test("runner never duplicates an ambiguous conversation create with no persisted ID", async () => {
    const { runner, state } = fixture({
        existing: { status: "unknown", conversationId: null }
    });
    const result = await runner.run({
        task: TASK,
        step: STEP,
        workerId: WORKER_ID,
        renewLease: async () => true
    });
    assert.equal(result.kind, "reconciliation_required");
    assert.equal(result.conversationId, null);
    assert.equal(state.calls.some(call => call[0] === "create"), false);
});

test("runner records uncertain create outcome as unknown and does not retry create", async () => {
    const { runner, state } = fixture({ failCreate: Object.assign(new Error("network"), { code: "OPENHANDS_TIMEOUT" }) });
    const result = await runner.run({
        task: TASK,
        step: STEP,
        workerId: WORKER_ID,
        renewLease: async () => true
    });
    assert.equal(result.kind, "reconciliation_required");
    assert.equal(result.errorCode, "OPENHANDS_TIMEOUT");
    assert.deepEqual(state.transitions, ["creating", "unknown"]);
});

test("runner marks waiting-for-confirmation as paused instead of claiming completion", async () => {
    const { runner, state } = fixture({
        existing: { status: "running", conversationId: CONVERSATION_ID },
        remoteStatuses: ["waiting_for_confirmation"]
    });
    const result = await runner.run({
        task: TASK,
        step: STEP,
        workerId: WORKER_ID,
        renewLease: async () => true
    });
    assert.equal(result.kind, "awaiting_approval");
    assert.equal(result.upstreamStatus, "waiting_for_confirmation");
    assert.equal(state.execution.status, "paused");
    assert.equal(state.calls.some(call => call[0] === "final"), false);
});

test("runner interrupts a cancelled task and persists cancelled state", async () => {
    const { runner, state } = fixture({
        existing: { status: "running", conversationId: CONVERSATION_ID },
        cancel: true
    });
    const result = await runner.run({
        task: TASK,
        step: STEP,
        workerId: WORKER_ID,
        renewLease: async () => true,
        isCancelled: async () => true
    });
    assert.equal(result.kind, "cancelled");
    assert.equal(state.calls.some(call => call[0] === "interrupt"), true);
    assert.equal(state.execution.status, "cancelled");
});

test("runner refuses to proceed when the lease renewal fails", async () => {
    const { runner, state } = fixture({ leaseResults: [false] });
    await assert.rejects(runner.run({
        task: TASK,
        step: STEP,
        workerId: WORKER_ID,
        renewLease: async () => ({ owned: false })
    }), error => error.code === "TASK_LEASE_LOST");
    assert.equal(state.calls.some(call => call[0] === "create"), false);
});

test("runner does not complete when the agent returns an empty final response", async () => {
    const { runner, state } = fixture({
        existing: { status: "running", conversationId: CONVERSATION_ID },
        remoteStatuses: ["finished"],
        finalResponse: ""
    });
    const result = await runner.run({
        task: TASK,
        step: STEP,
        workerId: WORKER_ID,
        renewLease: async () => true
    });
    assert.equal(result.kind, "failed");
    assert.equal(result.errorCode, "OPENHANDS_INVALID_FINAL_RESPONSE");
    assert.equal(state.execution.status, "failed");
});


test("runner refuses to reserve or create a conversation when Docker runtime is not advertised", async () => {
    const { runner, state } = fixture({ serverRuntimes: ["local"] });
    await assert.rejects(runner.run({
        task: TASK,
        step: STEP,
        workerId: WORKER_ID,
        renewLease: async () => true
    }), error => error.code === "OPENHANDS_DOCKER_RUNTIME_UNAVAILABLE");
    assert.equal(state.calls.some(call => call[0] === "reserve"), false);
    assert.equal(state.calls.some(call => call[0] === "create"), false);
});


test("runner does not issue a create request when another invocation already claimed the create intent", async () => {
    const { runner, state } = fixture({ competingCreate: true });
    const result = await runner.run({
        task: TASK,
        step: STEP,
        workerId: WORKER_ID,
        renewLease: async () => true
    });
    assert.equal(result.kind, "reconciliation_required");
    assert.equal(result.status, "creating");
    assert.equal(state.execution.status, "creating");
    assert.equal(state.calls.some(call => call[0] === "create"), false);
});


test("runner links a known conversation ID to unknown state if the created-state write fails", async () => {
    const { runner, state } = fixture({ failCreatedTransition: true });
    const result = await runner.run({
        task: TASK,
        step: STEP,
        workerId: WORKER_ID,
        renewLease: async () => true
    });
    assert.equal(result.kind, "reconciliation_required");
    assert.equal(result.conversationId, CONVERSATION_ID);
    assert.equal(state.execution.status, "unknown");
    assert.equal(state.execution.conversationId, CONVERSATION_ID);
    assert.equal(state.calls.filter(call => call[0] === "create").length, 1);
});


test("runner submits a step approval to OpenHands once and resumes the same conversation", async () => {
    const { runner, state } = fixture({
        existing: { status: "paused", conversationId: CONVERSATION_ID },
        remoteStatuses: ["waiting_for_confirmation", "running", "finished"]
    });
    const result = await runner.run({
        task: TASK,
        step: { ...STEP, approvalStatus: "approved" },
        workerId: WORKER_ID,
        renewLease: async () => true
    });
    assert.equal(result.kind, "completed");
    assert.equal(state.calls.filter(call => call[0] === "confirm").length, 1);
    assert.equal(state.calls.some(call => call[0] === "create"), false);
});

test("runner does not resubmit a confirmation whose remote outcome is ambiguous", async () => {
    const { runner, state } = fixture({
        existing: {
            status: "running",
            conversationId: CONVERSATION_ID,
            lastErrorCode: "OPENHANDS_CONFIRMATION_SUBMITTED"
        },
        remoteStatuses: ["waiting_for_confirmation"]
    });
    const result = await runner.run({
        task: TASK,
        step: { ...STEP, approvalStatus: "approved" },
        workerId: WORKER_ID,
        renewLease: async () => true
    });
    assert.equal(result.kind, "reconciliation_required");
    assert.equal(state.calls.some(call => call[0] === "confirm"), false);
});

test("runner resumes a timed-out paused conversation without creating a duplicate", async () => {
    const { runner, state } = fixture({
        existing: {
            status: "paused",
            conversationId: CONVERSATION_ID,
            lastErrorCode: "OPENHANDS_RUN_TIMEOUT"
        },
        remoteStatuses: ["paused", "running", "finished"]
    });
    const result = await runner.run({
        task: TASK,
        step: STEP,
        workerId: WORKER_ID,
        renewLease: async () => true
    });
    assert.equal(result.kind, "completed");
    assert.equal(state.calls.filter(call => call[0] === "run").length, 1);
    assert.equal(state.calls.some(call => call[0] === "create"), false);
});
