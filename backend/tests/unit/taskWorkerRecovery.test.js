const test = require("node:test");
const assert = require("node:assert/strict");
const createTaskWorker = require("../../src/services/taskWorker");

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };

function makeDatabase(task) {
    return {
        task,
        agentTask: {
            findMany: async () => [{ ...task, steps: [] }],
            findUnique: async () => task,
            updateMany: async ({ where, data }) => {
                if (where.id !== task.id || where.status !== task.status) return { count: 0 };
                if (Object.hasOwn(where, "workerId") && where.workerId !== task.workerId) return { count: 0 };
                Object.assign(task, data);
                return { count: 1 };
            }
        },
        agentTaskStep: {
            updateMany: async () => ({ count: 0 })
        }
    };
}

function makeTask(overrides = {}) {
    return {
        id: "recovery-test",
        title: "Recovery test",
        description: "Test task recovery",
        autoRun: true,
        status: "planning_failed",
        attempts: 1,
        maxAttempts: 3,
        workerId: null,
        leaseExpiresAt: null,
        nextRunAt: new Date(0),
        error: "Previous attempt failed",
        requiresApproval: false,
        approvalStatus: "not_required",
        steps: [],
        ...overrides
    };
}

async function waitFor(predicate) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
        if (predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 2));
    }
    throw new Error("Timed out waiting for task worker state.");
}

test("permanent planner errors fail immediately without scheduling another retry", async () => {
    const task = makeTask();
    const db = makeDatabase(task);
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "permanent-planner-worker",
        loggerInstance: silentLogger,
        planTask: async () => {
            throw new TypeError("Planner response was not valid JSON.");
        },
        config: {
            pollingIntervalMs: 5000,
            concurrency: 1,
            leaseDurationMs: 120000,
            shutdownTimeoutMs: 1000,
            retryBackoffBaseMs: 5000,
            retryBackoffMaxMs: 300000,
            candidateBatchSize: 10
        }
    });

    assert.equal(await worker.pollOnce(), 1);
    await waitFor(() => task.status === "failed");
    assert.equal(task.attempts, 1);
    assert.match(task.error, /Planner response was not valid JSON/);
    assert.equal(task.nextRunAt.getTime(), 0);
    assert.ok(task.failedAt instanceof Date);
    await worker.stop();
});

test("permanent execution errors fail immediately without scheduling another retry", async () => {
    const task = makeTask({ status: "planned", error: null });
    const db = makeDatabase(task);
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "permanent-execution-worker",
        loggerInstance: silentLogger,
        executeTask: async () => {
            task.status = "execution_failed";
            task.error = "Provider rejected the credentials.";
            return {
                kind: "failed",
                error: task.error,
                errorCategory: "permanent",
                service: "AI provider",
                status: 401
            };
        },
        config: {
            pollingIntervalMs: 5000,
            concurrency: 1,
            leaseDurationMs: 120000,
            shutdownTimeoutMs: 1000,
            retryBackoffBaseMs: 5000,
            retryBackoffMaxMs: 300000,
            candidateBatchSize: 10
        }
    });

    assert.equal(await worker.pollOnce(), 1);
    await waitFor(() => task.status === "failed");
    // The worker increments attempts when it claims the task, before execution.
    assert.equal(task.attempts, 1);
    assert.equal(task.error, "Provider rejected the credentials.");
    assert.equal(task.nextRunAt.getTime(), 0);
    await worker.stop();
});


test("worker preserves a longer retry time persisted by report generation", async () => {
    const persistedRetryAt = new Date(Date.now() + 15000);
    const task = makeTask({
        status: "planned",
        error: null,
        nextRunAt: new Date(0)
    });
    const db = makeDatabase(task);
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "preserve-report-retry-worker",
        loggerInstance: silentLogger,
        executeTask: async () => {
            task.status = "execution_failed";
            task.workerId = null;
            task.leaseExpiresAt = null;
            task.error = "Temporary claim verification outage.";
            task.nextRunAt = persistedRetryAt;
            const error = new Error(task.error);
            error.errorCategory = "transient";
            error.service = "claim_verification";
            throw error;
        },
        config: {
            pollingIntervalMs: 5000,
            concurrency: 1,
            leaseDurationMs: 120000,
            shutdownTimeoutMs: 1000,
            retryBackoffBaseMs: 500,
            retryBackoffMaxMs: 300000,
            candidateBatchSize: 10
        }
    });

    assert.equal(await worker.pollOnce(), 1);
    assert.equal(task.status, "execution_failed");
    assert.equal(task.nextRunAt.getTime(), persistedRetryAt.getTime(),
        "generic worker backoff must not shorten the report service's persisted deferral");
    await worker.stop();
});
