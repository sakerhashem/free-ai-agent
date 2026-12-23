const { randomUUID } = require("node:crypto");
const prisma = require("../database/prismaClient");
const planAgentTask = require("./taskPlanner");
const executeAgentTask = require("./taskExecutionService");
const { logger } = require("./logger");
const { calculateRetryDelay, classifyExternalError } = require("./retryPolicy");
const { createWorkerHeartbeatService } = require("./workerHeartbeatService");
const { createTaskEvent } = require("./taskEventService");
const { createTaskExecutionRuntime } = require("./agentRuntime/taskExecutionRuntime");
const { createOpenHandsRuntime } = require("./agentRuntime/openHandsRuntimeFactory");

const DEFAULTS = Object.freeze({
    pollingIntervalMs: 5000,
    concurrency: 2,
    leaseDurationMs: 120000,
    shutdownTimeoutMs: 30000,
    retryBackoffBaseMs: 5000,
    retryBackoffMaxMs: 300000,
    candidateBatchSize: 100
});

const LIMITS = Object.freeze({
    pollingIntervalMs: [250, 60000],
    concurrency: [1, 10],
    leaseDurationMs: [5000, 900000],
    shutdownTimeoutMs: [1000, 300000],
    retryBackoffBaseMs: [500, 60000]
});

function parseBoundedInteger(value, defaultValue, min, max) {
    if (value === undefined || value === null || String(value).trim() === "") {
        return defaultValue;
    }
    const parsed = Number(value);
    if (!Number.isInteger(parsed)) return defaultValue;
    return Math.min(Math.max(parsed, min), max);
}

function normalizeTaskIdFilter(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") {
        throw new TypeError("Worker taskIdFilter must be a string.");
    }

    const taskId = value.trim();
    if (!taskId || taskId.length > 128) {
        throw new TypeError("Worker taskIdFilter must contain 1 to 128 characters.");
    }
    return taskId;
}

function readTaskIdFilterFromArgs(args) {
    if (!Array.isArray(args)) {
        throw new TypeError("Worker arguments must be an array.");
    }

    let taskIdFilter = null;
    for (let index = 0; index < args.length; index += 1) {
        const argument = args[index];
        let value;

        if (argument === "--task-id") {
            value = args[index + 1];
            index += 1;
        } else if (typeof argument === "string" && argument.startsWith("--task-id=")) {
            value = argument.slice("--task-id=".length);
        } else {
            throw new TypeError(`Unsupported worker argument: ${String(argument)}`);
        }

        if (taskIdFilter !== null) {
            throw new TypeError("Specify --task-id only once.");
        }
        if (value === undefined || value === null) {
            throw new TypeError("--task-id requires a task id value.");
        }
        taskIdFilter = normalizeTaskIdFilter(value);
    }
    return taskIdFilter;
}

function readTaskWorkerConfig(env = process.env) {
    return {
        pollingIntervalMs: parseBoundedInteger(
            env.TASK_WORKER_POLL_INTERVAL_MS,
            DEFAULTS.pollingIntervalMs,
            ...LIMITS.pollingIntervalMs
        ),
        concurrency: parseBoundedInteger(
            env.TASK_WORKER_CONCURRENCY,
            DEFAULTS.concurrency,
            ...LIMITS.concurrency
        ),
        leaseDurationMs: parseBoundedInteger(
            env.TASK_WORKER_LEASE_DURATION_MS,
            DEFAULTS.leaseDurationMs,
            ...LIMITS.leaseDurationMs
        ),
        shutdownTimeoutMs: parseBoundedInteger(
            env.TASK_WORKER_SHUTDOWN_TIMEOUT_MS,
            DEFAULTS.shutdownTimeoutMs,
            ...LIMITS.shutdownTimeoutMs
        ),
        retryBackoffBaseMs: parseBoundedInteger(
            env.TASK_WORKER_RETRY_BACKOFF_BASE_MS,
            DEFAULTS.retryBackoffBaseMs,
            ...LIMITS.retryBackoffBaseMs
        ),
        retryBackoffMaxMs: DEFAULTS.retryBackoffMaxMs,
        candidateBatchSize: DEFAULTS.candidateBatchSize
    };
}

function isTaskApproved(task) {
    return !task.requiresApproval || task.approvalStatus === "approved";
}

function hasPendingStepApproval(task) {
    return (task.steps || []).some(
        step => step.requiresApproval && step.approvalStatus !== "approved"
    );
}

function createTaskWorker({
    prismaClient = prisma,
    planTask = planAgentTask,
    executeTask = executeAgentTask,
    loggerInstance = logger,
    config = readTaskWorkerConfig(),
    taskIdFilter: requestedTaskIdFilter = null,
    workerId = randomUUID(),
    now = () => new Date(),
    random = Math.random,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
    hasUsableModel = async () => true,
    executionRuntimeEnv = process.env,
    loadLangGraph,
} = {}) {
    const taskIdFilter = normalizeTaskIdFilter(requestedTaskIdFilter);
    let openHandsRuntime = null;
    try {
        openHandsRuntime = createOpenHandsRuntime({ env: executionRuntimeEnv, prismaClient });
    } catch (error) {
        loggerInstance.warn("OpenHands runtime is unavailable; standard task execution remains active.", {
            workerId,
            errorCode: typeof error?.code === "string" ? error.code : "OPENHANDS_RUNTIME_CONFIGURATION_ERROR"
        });
    }
    const openHandsRunner = openHandsRuntime?.status.executionAllowed === true
        ? openHandsRuntime.runner
        : null;
    let started = false;
    let stopping = false;
    let pollTimer = null;
    let heartbeatTimer = null;
    let pollPromise = null;
    let pollInFlight = false;
    const activeTasks = new Map();
    const executionRuntime = createTaskExecutionRuntime({
        executeTask,
        validateTaskPlan: executeTask === executeAgentTask ? executeAgentTask.validateTaskPlan : undefined,
        selectTaskStep: executeTask === executeAgentTask ? executeAgentTask.selectNextTaskStep : undefined,
        loadTask: taskId => prismaClient.agentTask.findUnique({
            where: { id: taskId },
            include: { steps: { orderBy: { stepNumber: "asc" } } }
        }),
        env: executionRuntimeEnv,
        ...(loadLangGraph ? { loadLangGraph } : {})
    });
    const heartbeatService = createWorkerHeartbeatService({ prismaClient, workerId, now });
    let statusHeartbeatTimer = null;

    function taskLog(level, message, taskId, metadata = {}) {
        loggerInstance[level](message, { taskId, workerId, ...metadata });
    }

    function runnableTasksQuery() {
        const currentTime = now();
        return {
            where: {
                ...(taskIdFilter ? { id: taskIdFilter } : {}),
                autoRun: true,
                nextRunAt: { lte: currentTime },
                OR: [
                    // Planning is preparation only, so it may run before approval.
                    { status: { in: ["queued", "planning_failed"] } },
                    {
                        AND: [
                            { status: { in: ["planned", "execution_failed", "awaiting_approval"] } },
                            { OR: [{ requiresApproval: false }, { approvalStatus: "approved" }] }
                        ]
                    },
                    {
                        status: "planning",
                        workerId: { not: null },
                        OR: [
                            { leaseExpiresAt: { lte: currentTime } },
                            { leaseExpiresAt: null }
                        ]
                    },
                    {
                        AND: [
                            { status: "running" },
                            { OR: [{ requiresApproval: false }, { approvalStatus: "approved" }] },
                            {
                                OR: [
                                    { leaseExpiresAt: { lte: currentTime } },
                                    { leaseExpiresAt: null }
                                ]
                            }
                        ]
                    }
                ]
            },
            orderBy: [
                { priority: "desc" },
                { createdAt: "asc" }
            ],
            take: config.candidateBatchSize,
            include: { steps: { orderBy: { stepNumber: "asc" } } }
        };
    }

    async function scheduleFailureRetry(taskId, error) {
        if (taskIdFilter && taskId !== taskIdFilter) return;

        try {
            const scopedTaskId = taskIdFilter || taskId;
            const task = await prismaClient.agentTask.findUnique({ where: { id: scopedTaskId } });
            if (!task || !["planning_failed", "execution_failed"].includes(task.status)) return;

            const maxAttempts = Number.isInteger(task.maxAttempts) && task.maxAttempts > 0
                ? task.maxAttempts
                : 3;
            const where = { id: scopedTaskId, status: task.status, workerId: null };
            const classification = classifyExternalError(error);
            const errorMessage = String(error?.error || error?.message || task.error || "Task failed.").slice(0, 1000);

            // Permanent failures must not consume the retry budget or create retry loops.
            if (classification.category === "permanent" || error?.retryable === false) {
                const update = await prismaClient.agentTask.updateMany({
                    where,
                    data: {
                        status: "failed",
                        error: errorMessage,
                        failedAt: now(),
                        workerId: null,
                        leaseExpiresAt: null
                    }
                });
                if (update.count === 1 && prismaClient.agentTaskStep?.updateMany) {
                    await prismaClient.agentTaskStep.updateMany({
                        where: {
                            taskId: scopedTaskId,
                            status: "retrying",
                            ...(error?.stepId ? { id: error.stepId } : {})
                        },
                        data: { status: "failed", error: errorMessage, completedAt: now() }
                    });
                }
                if (update.count === 1) {
                    await createTaskEvent(scopedTaskId, "task_failed", "Task failed permanently; retry skipped.", { errorCategory: "permanent" }, prismaClient);
                    taskLog("error", "Permanent task failure; retry skipped", taskId, {
                        status: "failed",
                        attempts: task.attempts,
                        maxAttempts,
                        service: error?.service || null,
                        errorCategory: "permanent",
                        error: errorMessage
                    });
                }
                return;
            }

            if (task.attempts >= maxAttempts) {
                const lastError = typeof task.error === "string" && task.error.trim()
                    ? task.error.trim().slice(0, 1000)
                    : null;
                const message = `Maximum task attempts (${maxAttempts}) reached.${lastError ? ` Last failure: ${lastError}` : ""}`;
                const update = await prismaClient.agentTask.updateMany({
                    where,
                    data: {
                        status: "failed",
                        error: message,
                        failedAt: now(),
                        leaseExpiresAt: null
                    }
                });
                if (update.count === 1) {
                    await createTaskEvent(scopedTaskId, "task_failed", "Task failed after exhausting its retry limit.", { maxAttempts }, prismaClient);
                    if (prismaClient.agentTaskStep?.updateMany) {
                        await prismaClient.agentTaskStep.updateMany({
                            where: {
                                taskId: scopedTaskId,
                                status: "retrying",
                                ...(error?.stepId ? { id: error.stepId } : {})
                            },
                            data: { status: "failed", error: message, completedAt: now() }
                        });
                    }
                    taskLog("error", "Task attempts exhausted", taskId, {
                        status: "failed",
                        attempts: task.attempts,
                        maxAttempts,
                        service: error?.service || null,
                        errorCategory: error?.errorCategory || "transient",
                        lastError
                    });
                }
                return;
            }

            const retryAfterMs = Number.isFinite(error?.retryAfterMs) ? error.retryAfterMs : null;
            const backoffMs = calculateRetryDelay({
                attempt: Math.max(task.attempts, 1),
                retryAfterMs,
                baseDelayMs: config.retryBackoffBaseMs,
                maxDelayMs: config.retryBackoffMaxMs,
                random
            });
            const calculatedRetryAt = new Date(now().getTime() + backoffMs);
            // The execution service may already have persisted a longer deferral
            // (for example a verifier outage or provider Retry-After). Never let
            // the worker's generic backoff shorten that durable retry schedule.
            const persistedRetryAt = task.nextRunAt instanceof Date
                ? task.nextRunAt
                : new Date(task.nextRunAt || 0);
            const retryAt = persistedRetryAt > calculatedRetryAt
                ? persistedRetryAt
                : calculatedRetryAt;
            const effectiveRetryDelayMs = Math.max(0, retryAt.getTime() - now().getTime());
            await prismaClient.agentTask.updateMany({
                where,
                data: { nextRunAt: retryAt }
            });
            taskLog("warn", "Task scheduled for retry", taskId, {
                status: task.status,
                service: error?.service || null,
                httpStatus: error?.httpStatus || error?.status || null,
                errorCategory: error?.errorCategory || "transient",
                retryAfterMs,
                retryDelayMs: effectiveRetryDelayMs,
                retryAt: retryAt.toISOString(),
                error: String(error?.error || error?.message || "Task failed.").slice(0, 1000)
            });
        } catch (scheduleError) {
            taskLog("error", "Could not schedule task retry", taskId, { error: scheduleError });
        }
    }

    async function processTask(task) {
        const taskId = task.id;
        if (taskIdFilter && taskId !== taskIdFilter) {
            taskLog("warn", "Ignored task outside the configured worker scope", taskId, { status: task.status });
            return;
        }
        taskLog("info", "Worker picked up task", taskId, { status: task.status });

        try {
            let currentTask = task;
            if (["queued", "planning_failed", "planning"].includes(task.status)) {
                const planning = await planTask(task, {
                    workerId,
                    leaseDurationMs: config.leaseDurationMs,
                    openHandsEnabled: Boolean(openHandsRunner)
                });
                taskLog("info", "Task planning returned", taskId, { status: planning.kind });

                if (!planning.task || !["planned", "already_planned"].includes(planning.kind)) {
                    return;
                }
                currentTask = planning.task;
            }

            if (stopping || !isTaskApproved(currentTask)) {
                return;
            }

            const execution = await executionRuntime.execute(taskId, {
                workerId,
                leaseDurationMs: config.leaseDurationMs,
                respectNextRunAt: true,
                ...(openHandsRunner ? { openHandsRunner } : {})
            });
            taskLog("info", "Task execution returned", taskId, { status: execution.kind });

            if (["failed", "rate_limited"].includes(execution.kind)) {
                await scheduleFailureRetry(taskId, execution);
            }
        } catch (error) {
            taskLog("error", "Worker task processing failed", taskId, { error });
            await scheduleFailureRetry(taskId, error);
        }
    }

    async function pollOnce() {
        if (stopping || pollInFlight) return 0;
        pollInFlight = true;

        try {
            const modelAvailable = await hasUsableModel();
            const candidates = await prismaClient.agentTask.findMany(runnableTasksQuery());
            if (stopping || !Array.isArray(candidates)) return 0;

            let launched = 0;
            for (const task of candidates) {
                if (stopping || activeTasks.size >= config.concurrency) break;
                if (!task?.id || activeTasks.has(task.id)) continue;

                const openHandsOnlyTask = Boolean(openHandsRunner) &&
                    task.plan?.taskClassification?.category === "software_development" &&
                    Array.isArray(task.steps) && task.steps.length > 0 &&
                    task.steps.every(step =>
                        step.status === "completed" ||
                        step.toolName === "workspace_edit" ||
                        step.toolName === "workspace_command"
                    );
                if (!modelAvailable && !openHandsOnlyTask) continue;

                const maxAttempts = Number.isInteger(task.maxAttempts) && task.maxAttempts > 0
                    ? task.maxAttempts
                    : 3;
                const executionBudgetStarts = task.status === "planned" ||
                    (task.status === "awaiting_approval" && !task.startedAt);
                if (task.attempts >= maxAttempts && !executionBudgetStarts) {
                    const lastError = typeof task.error === "string" && task.error.trim()
                        ? task.error.trim().slice(0, 1000)
                        : null;
                    const exhaustedMessage = `Maximum task attempts (${maxAttempts}) reached.${lastError ? ` Last failure: ${lastError}` : ""}`;
                    const exhausted = await prismaClient.agentTask.updateMany({
                        where: {
                            ...(taskIdFilter ? { id: taskIdFilter } : { id: task.id }),
                            status: task.status,
                            attempts: { gte: maxAttempts }
                        },
                        data: {
                            status: "failed",
                            error: exhaustedMessage,
                            failedAt: now(),
                            workerId: null,
                            leaseExpiresAt: null
                        }
                    });
                    if (exhausted.count === 1 && prismaClient.agentTaskStep?.updateMany) {
                        await prismaClient.agentTaskStep.updateMany({
                            where: { taskId: task.id, status: "retrying" },
                            data: {
                                status: "failed",
                                error: exhaustedMessage,
                                completedAt: now()
                            }
                        });
                    }
                    if (exhausted.count === 1) {
                        await createTaskEvent(task.id, "task_failed", "Task failed after exhausting its retry limit.", { maxAttempts }, prismaClient);
                        taskLog("error", "Task attempts exhausted", task.id, {
                            status: "failed",
                            attempts: task.attempts,
                            maxAttempts,
                            lastError
                        });
                    }
                    continue;
                }
                if (!isTaskApproved(task) && !["queued", "planning_failed", "planning"].includes(task.status)) continue;
                if (task.status === "awaiting_approval" && hasPendingStepApproval(task)) continue;

                const promise = Promise.resolve()
                    .then(() => processTask(task))
                    .finally(() => activeTasks.delete(task.id));
                activeTasks.set(task.id, promise);
                launched += 1;
            }
            return launched;
        } catch (error) {
            loggerInstance.error("Task worker polling failed", { workerId, error });
            return 0;
        } finally {
            pollInFlight = false;
        }
    }

    async function renewLeases() {
        const taskIds = [...activeTasks.keys()];
        if (taskIds.length === 0) return 0;

        try {
            const result = await prismaClient.agentTask.updateMany({
                where: {
                    id: { in: taskIdFilter ? taskIds.filter(id => id === taskIdFilter) : taskIds },
                    workerId,
                    status: { in: ["planning", "running"] }
                },
                data: { leaseExpiresAt: new Date(now().getTime() + config.leaseDurationMs) }
            });
            if (result.count > 0) {
                loggerInstance.debug("Worker leases renewed", {
                    workerId,
                    activeTaskCount: result.count
                });
            }
            return result.count;
        } catch (error) {
            loggerInstance.warn("Worker lease renewal failed", { workerId, error });
            return 0;
        }
    }

    function scheduleNextPoll(delay = config.pollingIntervalMs) {
        if (stopping) return;
        pollTimer = setTimeoutFn(() => {
            pollTimer = null;
            pollPromise = pollOnce().finally(() => {
                pollPromise = null;
                scheduleNextPoll();
            });
        }, delay);
    }

    function start() {
        if (started) return controller;
        started = true;
        stopping = false;
        heartbeatTimer = setIntervalFn(() => {
            renewLeases();
        }, Math.max(1000, Math.floor(config.leaseDurationMs / 3)));
        statusHeartbeatTimer = setIntervalFn(() => {
            heartbeatService.heartbeat(activeTasks.size).catch(error => {
                loggerInstance.warn("Worker status heartbeat failed", { workerId, error });
            });
        }, 15000);
        heartbeatService.heartbeat(0).catch(error => {
            loggerInstance.warn("Initial worker status heartbeat failed", { workerId, error });
        });
        loggerInstance.info("Task worker started", {
            workerId,
            pollingIntervalMs: config.pollingIntervalMs,
            concurrency: config.concurrency,
            leaseDurationMs: config.leaseDurationMs,
            executionRuntime: executionRuntime.kind
        });
        scheduleNextPoll(0);
        return controller;
    }

    async function stop({ timeoutMs = config.shutdownTimeoutMs } = {}) {
        if (stopping) {
            return { stopped: true, activeTaskIds: [...activeTasks.keys()] };
        }

        stopping = true;
        heartbeatService.heartbeat(activeTasks.size, "stopping").catch(error => {
            loggerInstance.warn("Worker stopping heartbeat failed", { workerId, error });
        });
        if (pollTimer) clearTimeoutFn(pollTimer);
        pollTimer = null;

        const draining = (async () => {
            if (pollPromise) await pollPromise;
            await Promise.allSettled([...activeTasks.values()]);
        })();

        let timeoutHandle;
        const outcome = await Promise.race([
            draining.then(() => "drained"),
            new Promise(resolve => {
                timeoutHandle = setTimeoutFn(() => resolve("timeout"), timeoutMs);
            })
        ]);
        if (timeoutHandle) clearTimeoutFn(timeoutHandle);
        if (heartbeatTimer) clearIntervalFn(heartbeatTimer);
        heartbeatTimer = null;
        if (statusHeartbeatTimer) clearIntervalFn(statusHeartbeatTimer);
        statusHeartbeatTimer = null;
        await heartbeatService.stop(activeTasks.size).catch(error => {
            loggerInstance.warn("Worker stopped heartbeat failed", { workerId, error });
        });

        const activeTaskIds = [...activeTasks.keys()];
        loggerInstance.info(outcome === "drained"
            ? "Task worker stopped gracefully"
            : "Task worker shutdown timed out; active leases left for recovery", {
            workerId,
            activeTaskIds,
            status: outcome
        });
        return { stopped: true, timedOut: outcome === "timeout", activeTaskIds };
    }

    const controller = {
        start,
        stop,
        pollOnce,
        renewLeases,
        getState: () => ({
            workerId,
            taskIdFilter,
            started,
            stopping,
            activeTaskIds: [...activeTasks.keys()],
            executionRuntime: executionRuntime.kind
        })
    };

    return controller;
}

module.exports = createTaskWorker;
module.exports.createTaskWorker = createTaskWorker;
module.exports.readTaskWorkerConfig = readTaskWorkerConfig;
module.exports.isTaskApproved = isTaskApproved;
module.exports.hasPendingStepApproval = hasPendingStepApproval;
module.exports.normalizeTaskIdFilter = normalizeTaskIdFilter;
module.exports.readTaskIdFilterFromArgs = readTaskIdFilterFromArgs;
module.exports.DEFAULTS = DEFAULTS;
