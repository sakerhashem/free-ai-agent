const test = require("node:test");
const assert = require("node:assert/strict");
const createTaskWorker = require("../../src/services/taskWorker");
const {
    readTaskWorkerConfig,
    readTaskIdFilterFromArgs,
    DEFAULTS
} = require("../../src/services/taskWorker");

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };

function makeTask(id, overrides = {}) {
    return {
        id,
        title: `Task ${id}`,
        description: "Research topic",
        priority: 0,
        autoRun: true,
        status: "planned",
        progress: 0,
        plan: { steps: [] },
        attempts: 0,
        maxAttempts: 3,
        requiresApproval: false,
        approvalStatus: "not_required",
        workerId: null,
        leaseExpiresAt: null,
        nextRunAt: new Date(Date.now() - 1000),
        createdAt: new Date(Date.now() - 1000),
        steps: [],
        ...overrides
    };
}

function matches(record, where) {
    if (!where) return true;
    if (where.OR && !where.OR.some(part => matches(record, part))) return false;
    if (where.AND && !where.AND.every(part => matches(record, part))) return false;
    for (const [key, condition] of Object.entries(where)) {
        if (key === "OR" || key === "AND") continue;
        const actual = record[key];
        if (condition && typeof condition === "object" && !(condition instanceof Date)) {
            if (Object.hasOwn(condition, "in") && !condition.in.includes(actual)) return false;
            if (Object.hasOwn(condition, "lte") && !(actual <= condition.lte)) return false;
            if (Object.hasOwn(condition, "not") && actual === condition.not) return false;
        } else if (actual !== condition) {
            return false;
        }
    }
    return true;
}

function makeDatabase(initialTasks = []) {
    const tasks = new Map(initialTasks.map(task => [task.id, { ...task }]));
    const queries = [];
    const updates = [];
    let queryFailures = 0;

    const db = {
        tasks,
        queries,
        updates,
        failNextQuery() { queryFailures += 1; },
        agentTask: {
            findMany: async args => {
                queries.push(args);
                if (queryFailures > 0) {
                    queryFailures -= 1;
                    throw new Error("temporary database connection failure");
                }
                return [...tasks.values()]
                    .filter(task => matches(task, args.where))
                    .sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt)
                    .slice(0, args.take)
                    .map(task => ({ ...task, steps: task.steps.map(step => ({ ...step })) }));
            },
            findUnique: async ({ where }) => tasks.get(where.id) || null,
            updateMany: async ({ where, data }) => {
                updates.push({ where, data });
                let count = 0;
                for (const task of tasks.values()) {
                    if (!matches(task, where)) continue;
                    for (const [key, value] of Object.entries(data)) {
                        task[key] = value && typeof value === "object" && Object.hasOwn(value, "increment")
                            ? (task[key] || 0) + value.increment
                            : value;
                    }
                    count += 1;
                }
                return { count };
            }
        }
    };
    return db;
}

function workerConfig(overrides = {}) {
    return {
        pollingIntervalMs: 5000,
        concurrency: 2,
        leaseDurationMs: 120000,
        shutdownTimeoutMs: 1000,
        retryBackoffBaseMs: 5000,
        retryBackoffMaxMs: 300000,
        candidateBatchSize: 100,
        ...overrides
    };
}

async function waitFor(predicate, timeoutMs = 1000) {
    const started = Date.now();
    while (!predicate()) {
        if (Date.now() - started > timeoutMs) throw new Error("Timed out waiting for worker condition.");
        await new Promise(resolve => setTimeout(resolve, 5));
    }
}

test("worker config has safe defaults and clamps values to bounded ranges", () => {
    assert.deepEqual(readTaskWorkerConfig({}), {
        ...DEFAULTS
    });
    const config = readTaskWorkerConfig({
        TASK_WORKER_POLL_INTERVAL_MS: "1",
        TASK_WORKER_CONCURRENCY: "1000",
        TASK_WORKER_LEASE_DURATION_MS: "10",
        TASK_WORKER_SHUTDOWN_TIMEOUT_MS: "invalid",
        TASK_WORKER_RETRY_BACKOFF_BASE_MS: "999999"
    });
    assert.equal(config.pollingIntervalMs, 250);
    assert.equal(config.concurrency, 10);
    assert.equal(config.leaseDurationMs, 5000);
    assert.equal(config.shutdownTimeoutMs, DEFAULTS.shutdownTimeoutMs);
    assert.equal(config.retryBackoffBaseMs, 60000);
    assert.equal(Object.hasOwn(config, "taskIdFilter"), false);
});

test("worker accepts an explicit isolated task id only as a local CLI argument", () => {
    assert.equal(readTaskIdFilterFromArgs([]), null);
    assert.equal(readTaskIdFilterFromArgs(["--task-id", "task-123"]), "task-123");
    assert.equal(readTaskIdFilterFromArgs(["--task-id=task-456"]), "task-456");
    assert.throws(() => readTaskIdFilterFromArgs(["--task-id"]), /requires a task id/);
    assert.throws(() => readTaskIdFilterFromArgs(["--task-id=x", "--task-id=y"]), /only once/);
    assert.throws(() => readTaskIdFilterFromArgs(["--unexpected"]), /Unsupported worker argument/);
});

test("an isolated worker processes only its explicit task id", async () => {
    const target = makeTask("isolated-target", { status: "queued" });
    const otherQueued = makeTask("other-queued", { status: "queued", attempts: 1 });
    const otherPlanned = makeTask("other-planned", { status: "planned", attempts: 1 });
    const db = makeDatabase([target, otherQueued, otherPlanned]);
    const plannedIds = [];
    const executedIds = [];
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-isolated",
        taskIdFilter: target.id,
        config: workerConfig(),
        loggerInstance: silentLogger,
        planTask: async task => {
            plannedIds.push(task.id);
            return { kind: "planned", task: { ...task, status: "planned" } };
        },
        executeTask: async taskId => {
            executedIds.push(taskId);
            return { kind: "completed" };
        }
    });

    assert.equal(worker.getState().taskIdFilter, target.id);
    assert.equal(await worker.pollOnce(), 1);
    await waitFor(() => executedIds.length === 1);

    assert.equal(db.queries[0].where.id, target.id);
    assert.deepEqual(plannedIds, [target.id]);
    assert.deepEqual(executedIds, [target.id]);
    assert.equal(db.tasks.get(otherQueued.id).status, "queued");
    assert.equal(db.tasks.get(otherQueued.id).attempts, 1);
    assert.equal(db.tasks.get(otherPlanned.id).status, "planned");
    assert.equal(db.tasks.get(otherPlanned.id).attempts, 1);
    await worker.stop();
});

test("global worker only plans and executes tasks explicitly opted into automatic execution", async () => {
    const enabled = makeTask("auto-enabled", { status: "queued", autoRun: true });
    const disabled = makeTask("auto-disabled", { status: "queued", autoRun: false });
    const db = makeDatabase([enabled, disabled]);
    const executedIds = [];
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-auto-run-opt-in",
        config: workerConfig(),
        loggerInstance: silentLogger,
        planTask: async task => ({ kind: "planned", task: { ...task, status: "planned" } }),
        executeTask: async taskId => { executedIds.push(taskId); return { kind: "completed" }; }
    });
    assert.equal(await worker.pollOnce(), 1);
    await waitFor(() => executedIds.length === 1);
    assert.equal(db.queries[0].where.autoRun, true);
    assert.deepEqual(executedIds, [enabled.id]);
    assert.equal(disabled.status, "queued");
    await worker.stop();
});

test("isolated lease recovery does not discover or update other expired leases", async () => {
    const expired = new Date(Date.now() - 60000);
    const target = makeTask("isolated-expired", {
        status: "running",
        workerId: "crashed-worker",
        leaseExpiresAt: expired,
        attempts: 1
    });
    const otherRunning = makeTask("other-expired-running", {
        status: "running",
        workerId: "other-crashed-worker",
        leaseExpiresAt: expired,
        attempts: 1
    });
    const otherPlanning = makeTask("other-expired-planning", {
        status: "planning",
        workerId: "other-crashed-worker",
        leaseExpiresAt: expired,
        attempts: 1
    });
    const db = makeDatabase([target, otherRunning, otherPlanning]);
    const executionIds = [];
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-isolated-recovery",
        taskIdFilter: target.id,
        config: workerConfig(),
        loggerInstance: silentLogger,
        executeTask: async taskId => {
            executionIds.push(taskId);
            return { kind: "completed" };
        }
    });

    assert.equal(await worker.pollOnce(), 1);
    await waitFor(() => executionIds.length === 1);
    assert.equal(db.queries[0].where.id, target.id);
    assert.deepEqual(executionIds, [target.id]);
    assert.equal(db.tasks.get(otherRunning.id).status, "running");
    assert.equal(db.tasks.get(otherRunning.id).workerId, "other-crashed-worker");
    assert.equal(db.tasks.get(otherPlanning.id).status, "planning");
    assert.equal(db.tasks.get(otherPlanning.id).workerId, "other-crashed-worker");
    assert.deepEqual(db.updates, []);
    await worker.stop();
});

test("isolated retries reread and update only the configured task", async () => {
    const target = makeTask("isolated-retry", { status: "planned" });
    const otherQueued = makeTask("other-retry-queued", { status: "queued" });
    const otherFailed = makeTask("other-retry-failed", { status: "execution_failed", attempts: 1 });
    const db = makeDatabase([target, otherQueued, otherFailed]);
    const retryLookups = [];
    const originalFindUnique = db.agentTask.findUnique;
    db.agentTask.findUnique = async args => {
        retryLookups.push(args.where.id);
        return originalFindUnique(args);
    };
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-isolated-retry",
        taskIdFilter: target.id,
        config: workerConfig(),
        loggerInstance: silentLogger,
        executeTask: async taskId => {
            db.tasks.get(taskId).status = "execution_failed";
            db.tasks.get(taskId).workerId = null;
            return { kind: "failed", error: "safe test failure" };
        }
    });

    assert.equal(await worker.pollOnce(), 1);
    await waitFor(() => db.updates.length === 1);
    assert.deepEqual(retryLookups, [target.id]);
    assert.equal(db.updates[0].where.id, target.id);
    assert.ok(db.tasks.get(target.id).nextRunAt > new Date());
    assert.equal(db.tasks.get(otherQueued.id).status, "queued");
    assert.equal(db.tasks.get(otherFailed.id).status, "execution_failed");
    await worker.stop();
});

test("worker schedules rate-limited tasks using Retry-After within task retry limits", async () => {
    const clock = new Date("2026-03-01T00:00:00.000Z");
    const target = makeTask("rate-limited-task", {
        status: "planned",
        attempts: 1,
        nextRunAt: new Date(clock.getTime() - 1000)
    });
    const db = makeDatabase([target]);
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-rate-limit",
        config: workerConfig({ retryBackoffBaseMs: 5000, retryBackoffMaxMs: 300000 }),
        now: () => clock,
        random: () => 0.5,
        loggerInstance: silentLogger,
        executeTask: async taskId => {
            db.tasks.get(taskId).status = "execution_failed";
            return {
                kind: "rate_limited",
                error: "Tavily Search request failed: HTTP 429",
                service: "Tavily Search",
                httpStatus: 429,
                errorCategory: "rate_limited",
                retryAfterMs: 60000
            };
        }
    });

    assert.equal(await worker.pollOnce(), 1);
    await waitFor(() => db.updates.length === 1);
    assert.equal(db.tasks.get(target.id).nextRunAt.getTime(), clock.getTime() + 60000);
    assert.equal(db.tasks.get(target.id).attempts, 1);
    assert.equal(db.tasks.get(target.id).status, "execution_failed");
    await worker.stop();
});

test("does not exhaust a planned task before its separate execution retry budget starts", async () => {
    const target = makeTask("planned-legacy-attempts", { attempts: 3, maxAttempts: 3 });
    const db = makeDatabase([target]);
    let executed = 0;
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-fresh-execution-budget",
        config: workerConfig(),
        loggerInstance: silentLogger,
        executeTask: async () => { executed += 1; return { kind: "completed" }; }
    });

    assert.equal(await worker.pollOnce(), 1);
    await waitFor(() => executed === 1);
    assert.equal(db.tasks.get(target.id).status, "planned");
    assert.equal(db.updates.length, 0);
    await worker.stop();
});

test("preserves the finalization failure when the task retry budget is exhausted", async () => {
    const target = makeTask("failed-finalization", {
        status: "execution_failed",
        attempts: 3,
        maxAttempts: 3,
        error: "Final report response was not valid JSON."
    });
    const db = makeDatabase([target]);
    const logs = [];
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-report-exhaustion",
        config: workerConfig(),
        loggerInstance: {
            info() {}, warn() {}, debug() {},
            error: (message, metadata) => logs.push({ message, metadata })
        }
    });

    assert.equal(await worker.pollOnce(), 0);
    assert.equal(db.tasks.get(target.id).status, "failed");
    assert.match(db.tasks.get(target.id).error, /Maximum task attempts \(3\) reached/);
    assert.match(db.tasks.get(target.id).error, /Final report response was not valid JSON/);
    const exhaustionLog = logs.find(entry => entry.message === "Task attempts exhausted");
    assert.match(exhaustionLog.metadata.lastError, /Final report response was not valid JSON/);
    await worker.stop();
});

test("worker without a task filter keeps processing globally ordered candidates", async () => {
    const db = makeDatabase([
        makeTask("global-queued", { status: "queued", priority: 8 }),
        makeTask("global-planned", { status: "planned", priority: 4 })
    ]);
    const executed = [];
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-global",
        config: workerConfig({ concurrency: 2 }),
        loggerInstance: silentLogger,
        planTask: async task => ({ kind: "planned", task: { ...task, status: "planned" } }),
        executeTask: async taskId => {
            executed.push(taskId);
            return { kind: "completed" };
        }
    });

    assert.equal(worker.getState().taskIdFilter, null);
    assert.equal(await worker.pollOnce(), 2);
    await waitFor(() => executed.length === 2);
    assert.equal(Object.hasOwn(db.queries[0].where, "id"), false);
    assert.deepEqual(executed.sort(), ["global-planned", "global-queued"]);
    await worker.stop();
});

test("automatically plans and executes queued tasks using the existing handlers", async () => {
    const queued = makeTask("queued-1", { status: "queued" });
    const db = makeDatabase([queued]);
    const planCalls = [];
    const executionCalls = [];
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-a",
        config: workerConfig(),
        loggerInstance: silentLogger,
        planTask: async (task, options) => {
            planCalls.push({ taskId: task.id, options });
            return { kind: "planned", task: { ...task, status: "planned" } };
        },
        executeTask: async (taskId, options) => {
            executionCalls.push({ taskId, options });
            return { kind: "completed" };
        }
    });

    assert.equal(await worker.pollOnce(), 1);
    await waitFor(() => executionCalls.length === 1);
    assert.equal(planCalls.length, 1);
    assert.equal(planCalls[0].options.workerId, "worker-a");
    assert.equal(executionCalls[0].taskId, "queued-1");
    assert.equal(executionCalls[0].options.workerId, "worker-a");
    assert.equal(executionCalls[0].options.respectNextRunAt, true);
    await worker.stop();
});

test("fetches candidates in database priority order", async () => {
    const db = makeDatabase([
        makeTask("low", { priority: 1 }),
        makeTask("high", { priority: 9 }),
        makeTask("middle", { priority: 5 })
    ]);
    const started = [];
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-priority",
        config: workerConfig({ concurrency: 3 }),
        loggerInstance: silentLogger,
        executeTask: async taskId => {
            started.push(taskId);
            return { kind: "completed" };
        }
    });

    assert.equal(await worker.pollOnce(), 3);
    await waitFor(() => started.length === 3);
    assert.deepEqual(started, ["high", "middle", "low"]);
    assert.deepEqual(db.queries[0].orderBy, [{ priority: "desc" }, { createdAt: "asc" }]);
    await worker.stop();
});

test("two workers may discover the same task but only one atomic executor claim wins", async () => {
    const db = makeDatabase([makeTask("shared")]);
    let executionCount = 0;
    let releaseExecution;
    const gate = new Promise(resolve => { releaseExecution = resolve; });
    const executeTask = async (taskId, { workerId }) => {
        const claim = await db.agentTask.updateMany({
            where: { id: taskId, status: "planned" },
            data: { status: "running", workerId, leaseExpiresAt: new Date(Date.now() + 120000) }
        });
        if (claim.count !== 1) return { kind: "in_progress" };
        executionCount += 1;
        await gate;
        await db.agentTask.updateMany({
            where: { id: taskId, status: "running", workerId },
            data: { status: "completed", workerId: null, leaseExpiresAt: null }
        });
        return { kind: "completed" };
    };
    const options = { prismaClient: db, config: workerConfig(), loggerInstance: silentLogger, executeTask };
    const first = createTaskWorker({ ...options, workerId: "worker-1" });
    const second = createTaskWorker({ ...options, workerId: "worker-2" });

    await Promise.all([first.pollOnce(), second.pollOnce()]);
    await waitFor(() => executionCount === 1);
    assert.equal(executionCount, 1);
    releaseExecution();
    await Promise.all([first.stop(), second.stop()]);
    assert.equal(db.tasks.get("shared").status, "completed");
});

test("bounds concurrent task processing", async () => {
    const db = makeDatabase([makeTask("a"), makeTask("b"), makeTask("c"), makeTask("d")]);
    let active = 0;
    let maxActive = 0;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-limited",
        config: workerConfig({ concurrency: 2 }),
        loggerInstance: silentLogger,
        executeTask: async () => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            await gate;
            active -= 1;
            return { kind: "completed" };
        }
    });

    assert.equal(await worker.pollOnce(), 2);
    await waitFor(() => worker.getState().activeTaskIds.length === 2);
    assert.equal(maxActive, 2);
    release();
    await worker.stop();
    assert.equal(maxActive, 2);
});

test("renews leases for tasks owned by this worker", async () => {
    let clock = new Date("2026-01-01T00:00:00Z");
    const task = makeTask("lease", {
        nextRunAt: new Date(clock.getTime() - 1000),
        createdAt: new Date(clock.getTime() - 1000),
        leaseExpiresAt: new Date(clock.getTime() + 1000)
    });
    const db = makeDatabase([task]);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-lease",
        config: workerConfig({ leaseDurationMs: 30000 }),
        now: () => clock,
        loggerInstance: silentLogger,
        executeTask: async (_taskId, { workerId }) => {
            Object.assign(db.tasks.get("lease"), { status: "running", workerId });
            await gate;
            return { kind: "completed" };
        }
    });

    await worker.pollOnce();
    await waitFor(() => worker.getState().activeTaskIds.length === 1);
    clock = new Date(clock.getTime() + 10000);
    assert.equal(await worker.renewLeases(), 1);
    assert.equal(db.tasks.get("lease").leaseExpiresAt.getTime(), clock.getTime() + 30000);
    release();
    await worker.stop();
});

test("discovers an expired running lease for recovery", async () => {
    const expired = new Date(Date.now() - 60000);
    const db = makeDatabase([makeTask("stale", {
        status: "running",
        workerId: "crashed-worker",
        leaseExpiresAt: expired,
        attempts: 1
    })]);
    const executionCalls = [];
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "recovery-worker",
        config: workerConfig(),
        loggerInstance: silentLogger,
        executeTask: async (...args) => { executionCalls.push(args); return { kind: "completed" }; }
    });

    assert.equal(await worker.pollOnce(), 1);
    await waitFor(() => executionCalls.length === 1);
    assert.equal(executionCalls[0][0], "stale");
    assert.equal(executionCalls[0][1].workerId, "recovery-worker");
    assert.ok(JSON.stringify(db.queries[0].where).includes("leaseExpiresAt"));
    await worker.stop();
});

test("plans auto-run tasks before human approval but never executes them", async () => {
    const approvalTask = makeTask("approval-plan", {
        status: "queued",
        requiresApproval: true,
        approvalStatus: "pending"
    });
    const db = makeDatabase([approvalTask]);
    const plannedIds = [];
    const executedIds = [];
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-approval-plan",
        config: workerConfig(),
        loggerInstance: silentLogger,
        planTask: async task => {
            plannedIds.push(task.id);
            return {
                kind: "planned",
                task: { ...task, status: "awaiting_approval", requiresApproval: true, approvalStatus: "pending" }
            };
        },
        executeTask: async taskId => { executedIds.push(taskId); return { kind: "completed" }; }
    });

    assert.equal(await worker.pollOnce(), 1);
    await waitFor(() => plannedIds.length === 1);
    assert.deepEqual(plannedIds, ["approval-plan"]);
    assert.deepEqual(executedIds, []);
    await worker.stop();
});

test("does not process cancelled or unapproved tasks", async () => {
    const db = makeDatabase([
        makeTask("cancelled", { status: "cancelled" }),
        makeTask("approval-task", { requiresApproval: true, approvalStatus: "pending" }),
        makeTask("approval-step", {
            status: "awaiting_approval",
            steps: [{ requiresApproval: true, approvalStatus: "pending" }]
        })
    ]);
    let calls = 0;
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-approval",
        config: workerConfig(),
        loggerInstance: silentLogger,
        executeTask: async () => { calls += 1; return { kind: "completed" }; }
    });

    assert.equal(await worker.pollOnce(), 0);
    assert.equal(calls, 0);
    const statusFilter = JSON.stringify(db.queries[0].where);
    assert.equal(statusFilter.includes("cancelled"), false);
    await worker.stop();
});

test("stops claiming and leaves active leases recoverable after shutdown timeout", async () => {
    const task = makeTask("shutdown");
    const db = makeDatabase([task]);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let heartbeatCleared = false;
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-shutdown",
        config: workerConfig(),
        loggerInstance: silentLogger,
        setIntervalFn: () => "heartbeat",
        clearIntervalFn: () => { heartbeatCleared = true; },
        executeTask: async () => {
            Object.assign(db.tasks.get("shutdown"), {
                status: "running",
                workerId: "worker-shutdown",
                leaseExpiresAt: new Date(Date.now() + 60000)
            });
            await gate;
            return { kind: "completed" };
        }
    });

    worker.start();
    await worker.pollOnce();
    await waitFor(() => worker.getState().activeTaskIds.length === 1);
    const stopping = worker.stop({ timeoutMs: 20 });
    assert.equal(heartbeatCleared, false);
    await worker.renewLeases();
    const result = await stopping;
    assert.equal(result.timedOut, true);
    assert.deepEqual(result.activeTaskIds, ["shutdown"]);
    assert.equal(db.tasks.get("shutdown").workerId, "worker-shutdown");
    assert.equal(db.updates.some(update => update.data.leaseExpiresAt instanceof Date), true);
    assert.equal(heartbeatCleared, true);
    release();
});

test("recovers on the next poll after a transient database failure", async () => {
    const db = makeDatabase([makeTask("recover-poll")]);
    db.failNextQuery();
    let executed = 0;
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-db-retry",
        config: workerConfig(),
        loggerInstance: silentLogger,
        executeTask: async () => { executed += 1; return { kind: "completed" }; }
    });

    assert.equal(await worker.pollOnce(), 0);
    assert.equal(await worker.pollOnce(), 1);
    await waitFor(() => executed === 1);
    assert.equal(db.queries.length, 2);
    await worker.stop();
});


test("worker passes the gated OpenHands capability to planning and execution", async () => {
    const target = makeTask("openhands-worker", { status: "queued" });
    const db = makeDatabase([target]);
    const env = {
        ENABLE_OPENHANDS_TASK_RUNTIME: "true",
        APPROVE_OPENHANDS_TASK_EXECUTION: "true",
        OPENHANDS_AGENT_SERVER_URL: "https://agent.example",
        OPENHANDS_AGENT_SERVER_API_KEY: "x".repeat(48),
        OPENHANDS_AGENT_PROFILE_ID: "123e4567-e89b-42d3-a456-426614174002"
    };
    let planningOptions;
    let executionOptions;
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-openhands",
        executionRuntimeEnv: env,
        config: workerConfig(),
        loggerInstance: silentLogger,
        planTask: async (_task, options) => {
            planningOptions = options;
            return {
                kind: "planned",
                task: {
                    ...target,
                    status: "planned",
                    plan: { taskClassification: { category: "software_development" } },
                    steps: [{ toolName: "workspace_edit", status: "pending" }]
                }
            };
        },
        executeTask: async (_taskId, options) => {
            executionOptions = options;
            return { kind: "completed" };
        }
    });
    assert.equal(await worker.pollOnce(), 1);
    await waitFor(() => executionOptions !== undefined);
    assert.equal(planningOptions.openHandsEnabled, true);
    assert.equal(typeof executionOptions.openHandsRunner.run, "function");
    await worker.stop();
});

test("worker continues standard task processing when explicitly requested OpenHands configuration is invalid", async () => {
    const target = makeTask("invalid-openhands-config", { status: "queued" });
    const db = makeDatabase([target]);
    let executed = false;
    const worker = createTaskWorker({
        prismaClient: db,
        workerId: "worker-openhands-config-fallback",
        executionRuntimeEnv: {
            ENABLE_OPENHANDS_TASK_RUNTIME: "true",
            APPROVE_OPENHANDS_TASK_EXECUTION: "true",
            OPENHANDS_AGENT_SERVER_URL: "http://insecure.example"
        },
        config: workerConfig(),
        loggerInstance: silentLogger,
        planTask: async task => ({ kind: "planned", task: { ...task, status: "planned" } }),
        executeTask: async () => { executed = true; return { kind: "completed" }; }
    });
    assert.equal(await worker.pollOnce(), 1);
    await waitFor(() => executed);
    await worker.stop();
});
