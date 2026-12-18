const test = require("node:test");
const assert = require("node:assert/strict");
const { createAgentTaskService } = require("../../src/services/agentTaskService");

const TERMINAL_STATUSES = ["completed", "failed", "cancelled"];

function makeDb(task, steps = []) {
    const state = { task: { ...task }, steps: steps.map(step => ({ ...step })), deleted: false, events: [] };
    const client = {
        state,
        agentTask: {
            findUnique: async ({ where }) => {
                if (where.id !== state.task.id) return null;
                return {
                    ...state.task,
                    steps: state.steps.map(step => ({ ...step })).sort((a, b) => a.stepNumber - b.stepNumber)
                };
            },
            update: async ({ where, data, include }) => {
                if (where.id !== state.task.id) throw new Error("not found");
                for (const [key, value] of Object.entries(data)) {
                    if (value && typeof value === "object" && Object.hasOwn(value, "increment")) {
                        state.task[key] = (state.task[key] || 0) + value.increment;
                    } else {
                        state.task[key] = value;
                    }
                }
                const result = {
                    ...state.task,
                    steps: state.steps.map(step => ({ ...step })).sort((a, b) => a.stepNumber - b.stepNumber)
                };
                return include && include.steps ? result : result;
            },
            updateMany: async ({ where, data }) => {
                if (where.id !== state.task.id) return { count: 0 };
                if (where.status && where.status.notIn && where.status.notIn.includes(state.task.status)) return { count: 0 };
                if (where.status && typeof where.status === "string" && state.task.status !== where.status) return { count: 0 };
                for (const [key, value] of Object.entries(data)) {
                    if (value && typeof value === "object" && Object.hasOwn(value, "increment")) {
                        state.task[key] = (state.task[key] || 0) + value.increment;
                    } else {
                        state.task[key] = value;
                    }
                }
                return { count: 1 };
            },
            delete: async ({ where }) => {
                if (where.id !== state.task.id) throw new Error("not found");
                state.deleted = true;
                state.steps = [];
                return { ...state.task };
            }
        },
        agentTaskEvent: {
            create: async ({ data }) => {
                const event = { id: `event-${state.events.length + 1}`, ...data, createdAt: new Date() };
                state.events.push(event);
                return event;
            }
        },
        agentTaskStep: {
            updateMany: async ({ where, data }) => {
                let count = 0;
                for (const step of state.steps) {
                    if (step.taskId !== where.taskId) continue;
                    if (where.status && where.status.not && step.status === where.status.not) continue;
                    if (where.status && where.status.in && !where.status.in.includes(step.status)) continue;
                    for (const [key, value] of Object.entries(data)) {
                        step[key] = value;
                    }
                    count += 1;
                }
                return { count };
            },
            deleteMany: async ({ where }) => {
                let count = 0;
                if (where.taskId) {
                    state.steps = state.steps.filter(step => {
                        if (step.taskId === where.taskId) {
                            count += 1;
                            return false;
                        }
                        return true;
                    });
                }
                return { count };
            }
        }
    };
    client.$transaction = async callback => callback(client);
    return client;
}

function baseTask(overrides = {}) {
    return {
        id: "task-1",
        title: "Research task",
        description: "Research the topic.",
        status: "planned",
        priority: 0,
        progress: 0,
        attempts: 0,
        maxAttempts: 3,
        requiresApproval: false,
        approvalStatus: "not_required",
        workerId: null,
        leaseExpiresAt: null,
        nextRunAt: new Date(Date.now() - 1000),
        startedAt: null,
        completedAt: null,
        failedAt: null,
        error: null,
        result: null,
        plan: null,
        ...overrides
    };
}

function baseStep(overrides = {}) {
    return {
        id: "step-1",
        taskId: "task-1",
        stepNumber: 1,
        title: "Step 1",
        description: "Do something",
        toolName: "analyze_text",
        status: "pending",
        input: null,
        output: null,
        error: null,
        attempts: 0,
        maxAttempts: 3,
        requiresApproval: false,
        approvalStatus: "not_required",
        startedAt: null,
        completedAt: null,
        ...overrides
    };
}

const silentLogger = { info() {}, warn() {}, error() {} };

test("retries a failed task and resets non-completed steps to pending", async () => {
    const db = makeDb(baseTask({ status: "failed", attempts: 3, error: "Something broke" }), [
        baseStep({ status: "failed", attempts: 2, error: "tool error" }),
        baseStep({ stepNumber: 2, id: "step-2", status: "pending" })
    ]);
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.retryAgentTask("task-1");

    assert.equal(result.kind, "retried");
    assert.equal(result.task.status, "planned");
    assert.equal(result.task.attempts, 0);
    assert.equal(result.task.error, null);
    assert.equal(result.task.workerId, null);
    assert.equal(result.task.leaseExpiresAt, null);
    assert.equal(result.task.result, null);
    assert.equal(db.state.steps.find(s => s.stepNumber === 1).status, "pending");
    assert.equal(db.state.steps.find(s => s.stepNumber === 1).attempts, 0);
    assert.equal(db.state.steps.find(s => s.stepNumber === 1).error, null);
    assert.equal(db.state.steps.find(s => s.stepNumber === 2).status, "pending");
});

test("retries an execution_failed task preserving completed step outputs", async () => {
    const db = makeDb(baseTask({ status: "execution_failed", attempts: 1, error: "Report failed" }), [
        baseStep({ status: "completed", attempts: 1, output: { analyzed: "Evidence" } })
    ]);
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.retryAgentTask("task-1");

    assert.equal(result.kind, "retried");
    assert.equal(result.task.status, "planned");
    assert.equal(result.task.attempts, 0);
    assert.equal(result.task.error, null);
    assert.equal(db.state.steps.find(s => s.stepNumber === 1).status, "completed");
    assert.deepEqual(db.state.steps.find(s => s.stepNumber === 1).output, { analyzed: "Evidence" });
    assert.equal(result.task.result, null);
});

test("report retry preserves all completed research outputs without resetting them", async () => {
    const storedResult = { previous: "report provider timed out" };
    const completedSteps = Array.from({ length: 14 }, (_, index) => baseStep({
        id: `step-${index + 1}`,
        stepNumber: index + 1,
        status: "completed",
        attempts: 1,
        output: { query: `stored query ${index + 1}`, results: [{ title: "Stored", snippet: "Persisted result" }] },
        completedAt: new Date()
    }));
    const db = makeDb(baseTask({ status: "execution_failed", attempts: 1, result: storedResult }), completedSteps);
    const retried = await createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger }).retryAgentTask("task-1");
    assert.equal(retried.kind, "retried");
    assert.equal(retried.task.steps.length, 14);
    assert.ok(retried.task.steps.every(step => step.status === "completed" && step.attempts === 1));
    assert.deepEqual(retried.task.steps.map(step => step.output), completedSteps.map(step => step.output));
    assert.deepEqual(retried.task.result, storedResult);
});

test("does not retry a completed task", async () => {
    const db = makeDb(baseTask({ status: "completed", result: { summary: "done" } }), [
        baseStep({ status: "completed", output: { x: 1 } })
    ]);
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.retryAgentTask("task-1");

    assert.equal(result.kind, "not_retryable");
    assert.equal(db.state.task.status, "completed");
});

test("does not retry a cancelled task", async () => {
    const db = makeDb(baseTask({ status: "cancelled" }));
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.retryAgentTask("task-1");

    assert.equal(result.kind, "not_retryable");
});

test("does not retry a task with a valid lease (in progress)", async () => {
    const future = new Date(Date.now() + 60000);
    const db = makeDb(baseTask({ status: "running", workerId: "worker-x", leaseExpiresAt: future }));
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.retryAgentTask("task-1");

    assert.equal(result.kind, "in_progress");
    assert.equal(db.state.task.status, "running");
});

test("does not retry a task not found", async () => {
    const db = makeDb(baseTask());
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.retryAgentTask("nonexistent");

    assert.equal(result.kind, "not_found");
});

test("updates title, description and priority of a queued task", async () => {
    const db = makeDb(baseTask({ status: "queued" }));
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.updateAgentTask("task-1", {
        title: "New title",
        description: "New description.",
        priority: 7
    });

    assert.equal(result.kind, "updated");
    assert.equal(result.task.title, "New title");
    assert.equal(result.task.description, "New description.");
    assert.equal(result.task.priority, 7);
    assert.equal(db.state.task.status, "queued");
});

test("allows users to opt a non-running task into or out of automatic worker execution", async () => {
    const db = makeDb(baseTask({ status: "queued", autoRun: false }));
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });
    const enabled = await service.updateAgentTask("task-1", { autoRun: true });
    assert.equal(enabled.kind, "updated");
    assert.equal(enabled.task.autoRun, true);
    const disabled = await service.updateAgentTask("task-1", { autoRun: false });
    assert.equal(disabled.kind, "updated");
    assert.equal(disabled.task.autoRun, false);
});

test("rejects non-boolean automatic execution preferences", async () => {
    const db = makeDb(baseTask({ status: "queued", autoRun: false }));
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });
    await assert.rejects(service.updateAgentTask("task-1", { autoRun: "yes" }), /must be a boolean/);
    assert.equal(db.state.task.autoRun, false);
});

test("updating description invalidates the plan and removes steps", async () => {
    const db = makeDb(baseTask({ status: "planned", plan: { steps: [] } }), [
        baseStep({ status: "pending" })
    ]);
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.updateAgentTask("task-1", {
        title: "Same title",
        description: "Completely new task description.",
        priority: 0
    });

    assert.equal(result.kind, "updated");
    assert.equal(result.task.status, "queued");
    assert.equal(result.task.plan, null);
    assert.equal(result.task.attempts, 0);
    assert.equal(result.task.workerId, null);
    assert.equal(result.task.leaseExpiresAt, null);
    assert.equal(db.state.steps.length, 0);
});

test("does not edit a running task with a valid lease", async () => {
    const future = new Date(Date.now() + 60000);
    const db = makeDb(baseTask({ status: "running", workerId: "worker-x", leaseExpiresAt: future }));
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.updateAgentTask("task-1", { title: "New title" });

    assert.equal(result.kind, "in_progress");
    assert.equal(db.state.task.title, "Research task");
});

test("does not edit a completed task", async () => {
    const db = makeDb(baseTask({ status: "completed" }));
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.updateAgentTask("task-1", { title: "New title" });

    assert.equal(result.kind, "already_finished");
});

test("validates priority range on update", async () => {
    const db = makeDb(baseTask({ status: "queued" }));
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    await assert.rejects(
        service.updateAgentTask("task-1", { priority: 11 }),
        /Priority must be an integer between 0 and 10./
    );
    await assert.rejects(
        service.updateAgentTask("task-1", { priority: -1 }),
        /Priority must be an integer between 0 and 10./
    );
    assert.equal(db.state.task.title, "Research task");
});

test("validates title length on update", async () => {
    const db = makeDb(baseTask({ status: "queued" }));
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    await assert.rejects(
        service.updateAgentTask("task-1", { title: "x".repeat(161) }),
        /Task title cannot exceed 160 characters./
    );
});

test("does not update a task not found", async () => {
    const db = makeDb(baseTask());
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.updateAgentTask("nonexistent", { title: "x" });

    assert.equal(result.kind, "not_found");
});

test("deletes a completed task and its steps", async () => {
    const db = makeDb(baseTask({ status: "completed" }), [baseStep({ status: "completed" })]);
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.deleteAgentTask("task-1");

    assert.equal(result.kind, "deleted");
    assert.equal(db.state.deleted, true);
    assert.equal(db.state.steps.length, 0);
});

test("deletes a queued task with steps (cancels first)", async () => {
    const db = makeDb(baseTask({ status: "queued" }), [baseStep({ status: "pending" })]);
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.deleteAgentTask("task-1");

    assert.equal(result.kind, "deleted");
    assert.equal(db.state.deleted, true);
    assert.equal(db.state.task.status, "cancelled");
    assert.equal(db.state.steps.length, 0);
});

test("does not delete a running task with a valid lease", async () => {
    const future = new Date(Date.now() + 60000);
    const db = makeDb(baseTask({ status: "running", workerId: "worker-x", leaseExpiresAt: future }));
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.deleteAgentTask("task-1");

    assert.equal(result.kind, "in_progress");
    assert.equal(db.state.deleted, false);
});

test("does not delete a task not found", async () => {
    const db = makeDb(baseTask());
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.deleteAgentTask("nonexistent");

    assert.equal(result.kind, "not_found");
});

test("cancels a running task and marks non-terminal steps as cancelled", async () => {
    const db = makeDb(baseTask({ status: "running", workerId: null, leaseExpiresAt: null }), [
        baseStep({ status: "pending" }),
        baseStep({ stepNumber: 2, id: "step-2", status: "running" })
    ]);
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.cancelAgentTask("task-1");

    assert.equal(result.kind, "cancelled");
    assert.equal(db.state.task.status, "cancelled");
    assert.equal(db.state.task.workerId, null);
    assert.equal(db.state.task.leaseExpiresAt, null);
    assert.equal(db.state.steps.find(s => s.stepNumber === 1).status, "cancelled");
    assert.equal(db.state.steps.find(s => s.stepNumber === 2).status, "cancelled");
});

test("does not cancel an already completed task", async () => {
    const db = makeDb(baseTask({ status: "completed" }));
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.cancelAgentTask("task-1");

    assert.equal(result.kind, "already_finished");
});

test("does not delete a non-running task with an active worker lease", async () => {
    const future = new Date(Date.now() + 60000);
    const db = makeDb(
        baseTask({ status: "execution_failed", workerId: "worker-x", leaseExpiresAt: future }),
        [baseStep({ status: "failed" })]
    );
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.deleteAgentTask("task-1");

    assert.equal(result.kind, "in_progress");
    assert.equal(db.state.deleted, false);
    assert.equal(db.state.task.status, "execution_failed");
});

test("does not delete a planned task with a running step", async () => {
    const db = makeDb(
        baseTask({ status: "planned", workerId: null, leaseExpiresAt: null }),
        [baseStep({ status: "running" })]
    );
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.deleteAgentTask("task-1");

    assert.equal(result.kind, "in_progress");
    assert.equal(db.state.deleted, false);
});

test("does not delete a queued task with a retrying step", async () => {
    const db = makeDb(
        baseTask({ status: "queued", workerId: null, leaseExpiresAt: null }),
        [baseStep({ status: "retrying" })]
    );
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.deleteAgentTask("task-1");

    assert.equal(result.kind, "in_progress");
    assert.equal(db.state.deleted, false);
});

test("deletes an execution_failed task when lease is expired", async () => {
    const past = new Date(Date.now() - 60000);
    const db = makeDb(
        baseTask({
            status: "execution_failed",
            workerId: "stale-worker",
            leaseExpiresAt: past,
        }),
        [baseStep({ status: "failed" })]
    );
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.deleteAgentTask("task-1");

    assert.equal(result.kind, "deleted");
    assert.equal(db.state.deleted, true);
});

test("does not edit a non-running task with an active worker lease", async () => {
    const future = new Date(Date.now() + 60000);
    const db = makeDb(
        baseTask({ status: "planned", workerId: "worker-x", leaseExpiresAt: future })
    );
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.updateAgentTask("task-1", { title: "New title" });

    assert.equal(result.kind, "in_progress");
    assert.equal(db.state.task.title, "Research task");
});

test("does not edit an execution_failed task with an active worker lease", async () => {
    const future = new Date(Date.now() + 60000);
    const db = makeDb(
        baseTask({ status: "execution_failed", workerId: "worker-x", leaseExpiresAt: future })
    );
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.updateAgentTask("task-1", { title: "New title" });

    assert.equal(result.kind, "in_progress");
    assert.equal(db.state.task.title, "Research task");
});

test("edits an execution_failed task when lease is expired", async () => {
    const past = new Date(Date.now() - 60000);
    const db = makeDb(
        baseTask({
            status: "execution_failed",
            workerId: "stale-worker",
            leaseExpiresAt: past,
        })
    );
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.updateAgentTask("task-1", { title: "New title" });

    assert.equal(result.kind, "updated");
    assert.equal(result.task.title, "New title");
});

test("does not retry a non-running task with an active worker lease", async () => {
    const future = new Date(Date.now() + 60000);
    const db = makeDb(
        baseTask({ status: "execution_failed", workerId: "worker-x", leaseExpiresAt: future })
    );
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.retryAgentTask("task-1");

    assert.equal(result.kind, "in_progress");
    assert.equal(db.state.task.status, "execution_failed");
});

test("retries an execution_failed task when lease is expired", async () => {
    const past = new Date(Date.now() - 60000);
    const db = makeDb(
        baseTask({
            status: "execution_failed",
            workerId: "stale-worker",
            leaseExpiresAt: past,
        }),
        [baseStep({ status: "completed", output: { analyzed: "Evidence" } })]
    );
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });

    const result = await service.retryAgentTask("task-1");

    assert.equal(result.kind, "retried");
    assert.equal(result.task.status, "planned");
    assert.equal(result.task.workerId, null);
    assert.equal(result.task.leaseExpiresAt, null);
});

test("records an activity event when a task is cancelled", async () => {
    const db = makeDb(baseTask({ status: "running" }));
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });
    const result = await service.cancelAgentTask("task-1");
    assert.equal(result.kind, "cancelled");
    assert.equal(db.state.events.length, 1);
    assert.equal(db.state.events[0].type, "task_cancelled");
});

test("records an activity event when a failed task is retried", async () => {
    const db = makeDb(baseTask({ status: "failed" }), [baseStep({ status: "failed" })]);
    const service = createAgentTaskService({ prismaClient: db, loggerInstance: silentLogger });
    const result = await service.retryAgentTask("task-1");
    assert.equal(result.kind, "retried");
    assert.equal(db.state.events.length, 1);
    assert.equal(db.state.events[0].type, "task_retried");
});
