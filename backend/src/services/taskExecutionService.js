const { randomUUID } = require("node:crypto");
const prisma = require("../database/prismaClient");
const { SAFE_TOOLS } = require("./taskTools");
const createFinalReport = require("./taskReportService");
const { hasUsableStepOutput, isValidFinalReport, getCompletedTaskIntegrityError } = require("./taskResultValidation");
const { logger } = require("./logger");
const {
    calculateRetryDelay,
    classifyExternalError,
    getRetryAfterMs
} = require("./retryPolicy");

const LEASE_DURATION_MS = 60 * 1000;
const RETRY_DELAY_BASE_MS = 1000;
const RETRY_DELAY_MAX_MS = 30 * 1000;
const RATE_LIMIT_RETRY_DELAY_BASE_MS = 5000;
const RATE_LIMIT_RETRY_DELAY_MAX_MS = 5 * 60 * 1000;
const MAX_OUTPUT_BYTES = 20 * 1024;
// Cover the bounded 5-minute web-search cooldown, the worker's bounded
// concurrency queue, and the 10-second HTTP timeout before reclaiming a step.
const STEP_RECOVERY_GRACE_MS = 7 * 60 * 1000;

function safeErrorMessage(error) {
    return String(error?.message || "Step execution failed.").slice(0, 2000);
}

const MAX_ANALYSIS_INPUT_CHARS = 5000;

function buildAnalysisText(task, step) {
    const evidence = (task?.steps || [])
        .filter(previous => previous.stepNumber < step.stepNumber &&
            previous.status === "completed" && previous.toolName === "web_search")
        .sort((a, b) => a.stepNumber - b.stepNumber)
        .flatMap(previous => {
            const output = previous.output;
            if (!Array.isArray(output?.results)) return [];
            const rows = output.results.map(result =>
                `- ${result.title} (${result.domain || "unknown domain"}; ${result.url}): ${result.snippet}`
            );
            return [`Search ${previous.stepNumber}: ${output.query || previous.description}`, ...rows];
        })
        .join("\n");
    if (!evidence) return step.description;
    const heading = `Task: ${task?.title || "Research task"}\nAnalysis: ${step.description}\nPrior web research:\n`;
    const combined = `${heading}${evidence}`;
    if (combined.length <= MAX_ANALYSIS_INPUT_CHARS) return combined;
    return `${combined.slice(0, MAX_ANALYSIS_INPUT_CHARS - 20)}\n[Evidence truncated]`;
}

function createTaskExecutionService({
    prismaClient = prisma,
    tools = SAFE_TOOLS,
    createReport = createFinalReport,
    loggerInstance = logger,
    makeWorkerId = randomUUID,
    sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
    now = () => new Date(),
    random = Math.random
} = {}) {
    async function readTask(taskId, includeSteps = true) {
        return prismaClient.agentTask.findUnique({
            where: { id: taskId },
            ...(includeSteps ? { include: { steps: { orderBy: { stepNumber: "asc" } } } } : {})
        });
    }

    async function response(kind, taskId, extra = {}) {
        const task = await readTask(taskId);
        return { kind, task, ...extra };
    }

    async function withTaskLease(taskId, workerId, leaseDurationMs, operation) {
        return prismaClient.$transaction(async transaction => {
            const lease = await transaction.agentTask.updateMany({
                where: {
                    id: taskId,
                    status: "running",
                    workerId,
                    leaseExpiresAt: { gt: now() }
                },
                data: { leaseExpiresAt: new Date(now().getTime() + leaseDurationMs) }
            });
            if (lease.count !== 1) return { owned: false };
            return { owned: true, value: await operation(transaction) };
        });
    }

    async function releaseTask(taskId, workerId, status, error = null, nextRunAt = null) {
        return withTaskLease(taskId, workerId, LEASE_DURATION_MS, transaction =>
            transaction.agentTask.updateMany({
                where: { id: taskId, status: "running", workerId },
                data: {
                    status,
                    error,
                    workerId: null,
                    leaseExpiresAt: null,
                    ...(nextRunAt ? { nextRunAt } : {}),
                    ...(["execution_failed", "failed"].includes(status) ? { failedAt: now() } : {})
                }
            })
        );
    }

    async function updateProgress(transaction, taskId, workerId, totalSteps, error = null, leaseDurationMs = LEASE_DURATION_MS) {
        const completedSteps = await transaction.agentTaskStep.count({
            where: { taskId, status: "completed" }
        });
        const progress = totalSteps === 0
            ? 0
            : Math.floor((completedSteps / totalSteps) * 100);

        return transaction.agentTask.updateMany({
            where: { id: taskId, status: "running", workerId, leaseExpiresAt: { gt: now() } },
            data: {
                progress,
                error,
                leaseExpiresAt: new Date(now().getTime() + leaseDurationMs)
            }
        });
    }

    async function pauseForApproval(task, step, workerId) {
        await withTaskLease(task.id, workerId, LEASE_DURATION_MS, async transaction => {
            await transaction.agentTaskStep.updateMany({
                where: { id: step.id, status: { in: ["pending", "retrying", "running"] } },
                data: { status: "awaiting_approval" }
            });
            return transaction.agentTask.updateMany({
                where: { id: task.id, status: "running", workerId },
                data: { status: "awaiting_approval", workerId: null, leaseExpiresAt: null, error: null }
            });
        });
        return response("approval_required", task.id, { stepNumber: step.stepNumber });
    }

    async function failTask(task, workerId, message, step = null, errorCategory = "permanent") {
        const terminal = ["permanent", "retry_exhausted"].includes(errorCategory);
        const status = terminal ? "failed" : "execution_failed";
        await withTaskLease(task.id, workerId, LEASE_DURATION_MS, async transaction => {
            if (step) {
                await transaction.agentTaskStep.updateMany({
                    where: { id: step.id, status: { in: ["pending", "retrying", "running", "awaiting_approval", "failed"] } },
                    data: { status: "failed", error: message, completedAt: now() }
                });
            }
            return transaction.agentTask.updateMany({
                where: { id: task.id, status: "running", workerId },
                data: {
                    status,
                    error: message,
                    workerId: null,
                    leaseExpiresAt: null,
                    ...(status === "execution_failed" || status === "failed" ? { failedAt: now() } : {})
                }
            });
        });
        return response("failed", task.id, {
            ...(step ? { stepNumber: step.stepNumber } : {}),
            error: message,
            errorCategory
        });
    }

    function prepareToolInput(step, task = null) {
        if (typeof step.toolName !== "string" || !Object.hasOwn(tools, step.toolName)) {
            throw new TypeError(`Tool is not allowed: ${String(step.toolName)}`);
        }

        const tool = tools[step.toolName];
        const input = step.input ?? (
            step.toolName === "web_search"
                ? { query: step.description }
                : step.toolName === "analyze_text"
                    ? { text: buildAnalysisText(task, step) }
                    : null
        );

        if (!input || typeof tool.validateInput !== "function" || typeof tool.execute !== "function") {
            throw new TypeError(`Tool configuration is invalid: ${step.toolName}`);
        }

        return { tool, input: tool.validateInput(input) };
    }

    async function executeStep(task, step, workerId, leaseDurationMs) {
        if (step.requiresApproval && step.approvalStatus !== "approved") {
            return { kind: "approval_required", step };
        }

        let prepared;
        try {
            prepared = prepareToolInput(step, task);
        } catch (error) {
            return { kind: "failed", error: safeErrorMessage(error), errorCategory: "permanent", step };
        }

        let attempts = Number.isInteger(step.attempts) ? step.attempts : 0;
        const maxAttempts = Number.isInteger(step.maxAttempts) && step.maxAttempts > 0
            ? step.maxAttempts
            : 3;

        if (attempts >= maxAttempts) {
            return {
                kind: "failed",
                error: `Maximum attempts (${maxAttempts}) reached for step ${step.stepNumber}.`,
                errorCategory: "retry_exhausted",
                step
            };
        }

        while (attempts < maxAttempts) {
            const latestTask = await readTask(task.id, false);
            if (!latestTask || latestTask.status === "cancelled") {
                return { kind: "cancelled" };
            }

            if (latestTask.requiresApproval && latestTask.approvalStatus !== "approved") {
                return { kind: "approval_required", step };
            }

            const fencedClaim = await withTaskLease(task.id, workerId, leaseDurationMs, transaction =>
                transaction.agentTaskStep.updateMany({
                    where: {
                        id: step.id,
                        status: { in: ["pending", "retrying", "awaiting_approval", "running", "failed"] },
                        attempts: { lt: maxAttempts }
                    },
                    data: {
                        status: "running",
                        attempts: { increment: 1 },
                        startedAt: now(),
                        error: null
                    }
                })
            );
            if (!fencedClaim.owned) return { kind: "lease_lost" };
            const claim = fencedClaim.value;

            if (claim.count !== 1) {
                const currentStep = await prismaClient.agentTaskStep.findUnique({ where: { id: step.id } });
                if (currentStep?.status === "completed") return { kind: "already_completed" };
                if (currentStep?.status === "cancelled") return { kind: "cancelled" };
                if (currentStep && currentStep.attempts >= maxAttempts) {
                    return {
                        kind: "failed",
                        error: `Maximum attempts (${maxAttempts}) reached for step ${step.stepNumber}.`,
                        errorCategory: "retry_exhausted",
                        step: currentStep
                    };
                }
                return { kind: "in_progress" };
            }

            attempts += 1;

            try {
                const output = await prepared.tool.execute(prepared.input, {
                    task: { id: task.id, title: task.title },
                    step: { id: step.id, stepNumber: step.stepNumber }
                });
                const serializedOutput = JSON.stringify(output);
                if (serializedOutput === undefined ||
                    Buffer.byteLength(serializedOutput) > MAX_OUTPUT_BYTES ||
                    !hasUsableStepOutput(output, step.toolName)) {
                    const error = new Error("Tool returned no usable output or exceeded the storage limit.");
                    error.errorCategory = "permanent";
                    throw error;
                }

                const latestAfterTool = await readTask(task.id, false);
                if (!latestAfterTool || latestAfterTool.status === "cancelled") {
                    return { kind: "cancelled" };
                }

                const persisted = await withTaskLease(task.id, workerId, leaseDurationMs, async transaction => {
                    const completed = await transaction.agentTaskStep.updateMany({
                        where: { id: step.id, status: "running" },
                        data: { status: "completed", output, error: null, completedAt: now() }
                    });
                    if (completed.count !== 1) return { count: 0 };
                    const progress = await updateProgress(
                        transaction,
                        task.id,
                        workerId,
                        task.steps.length,
                        null,
                        leaseDurationMs
                    );
                    return { count: completed.count, progressCount: progress.count };
                });
                if (!persisted.owned) return { kind: "lease_lost" };
                const completed = persisted.value;
                if (completed.count !== 1) return { kind: "cancelled" };
                if (completed.progressCount !== 1) return { kind: "lease_lost" };
                return { kind: "completed" };
            } catch (error) {
                const message = safeErrorMessage(error);
                const classification = classifyExternalError(error);
                const retrying = classification.retryable && attempts < maxAttempts;
                const retryAfterMs = getRetryAfterMs(error, now().getTime());

                const persistedFailure = await withTaskLease(task.id, workerId, leaseDurationMs, async transaction => {
                    const failed = await transaction.agentTaskStep.updateMany({
                        where: { id: step.id, status: "running" },
                        data: {
                            status: retrying ? "retrying" : "failed",
                            error: message,
                            ...(retrying ? {} : { completedAt: now() })
                        }
                    });
                    if (failed.count !== 1) return { count: 0 };
                    const progress = await updateProgress(
                        transaction,
                        task.id,
                        workerId,
                        task.steps.length,
                        message,
                        leaseDurationMs
                    );
                    return { count: failed.count, progressCount: progress.count };
                });
                if (!persistedFailure.owned) return { kind: "lease_lost" };
                if (persistedFailure.value.count !== 1 || persistedFailure.value.progressCount !== 1) {
                    return { kind: "lease_lost" };
                }

                if (classification.category === "rate_limited" && retrying) {
                    return {
                        kind: "rate_limited",
                        error: message,
                        errorCategory: classification.category,
                        httpStatus: classification.status,
                        service: error.service || (step.toolName === "web_search" ? "Tavily Search" : null),
                        retryAfterMs,
                        rateLimitDelayMs: error.rateLimitDelayMs ?? null,
                        stepId: step.id,
                        stepNumber: step.stepNumber,
                        step
                    };
                }

                if (!retrying) {
                    return {
                        kind: "failed",
                        error: message,
                        errorCategory: classification.retryable ? "retry_exhausted" : "permanent",
                        httpStatus: classification.status,
                        service: error.service || null,
                        step
                    };
                }

                const retryDelayMs = calculateRetryDelay({
                    attempt: attempts,
                    retryAfterMs,
                    baseDelayMs: RETRY_DELAY_BASE_MS,
                    maxDelayMs: RETRY_DELAY_MAX_MS,
                    random
                });
                loggerInstance.warn("Temporary task step error; retrying", {
                    taskId: task.id,
                    stepNumber: step.stepNumber,
                    toolName: step.toolName,
                    service: error.service || null,
                    httpStatus: classification.status,
                    errorCategory: classification.category,
                    retryDelayMs
                });
                await sleep(retryDelayMs);
            }
        }

        return { kind: "failed", error: "Step attempts exhausted.", step };
    }

    async function executeTask(taskOrId, options = {}) {
        const taskId = typeof taskOrId === "string" ? taskOrId : taskOrId?.id;
        if (typeof taskId !== "string" || !taskId) {
            throw new TypeError("An existing task id is required.");
        }

        let task = await readTask(taskId);
        if (!task) return { kind: "not_found", task: null };
        if (task.status === "cancelled") return { kind: "cancelled", task };
        if (task.status === "completed") {
            const integrityError = getCompletedTaskIntegrityError(task);
            return integrityError
                ? { kind: "integrity_error", task, error: integrityError }
                : { kind: "completed", task };
        }
        if (task.status === "running" && task.leaseExpiresAt && task.leaseExpiresAt > now()) {
            return { kind: "in_progress", task };
        }

        // Do not steal task ownership while a prior worker may still be inside a
        // bounded tool call. Keeping the old owner intact also lets its heartbeat
        // renew the lease if it is merely delayed rather than dead.
        const recoveringActiveStep = task.steps?.find(step =>
            step.status === "running" &&
            step.startedAt instanceof Date &&
            now().getTime() - step.startedAt.getTime() < STEP_RECOVERY_GRACE_MS
        );
        if (recoveringActiveStep) {
            return {
                kind: "in_progress",
                task,
                stepNumber: recoveringActiveStep.stepNumber
            };
        }

        if (task.requiresApproval && task.approvalStatus !== "approved") {
            if (["planned", "execution_failed"].includes(task.status)) {
                await prismaClient.agentTask.updateMany({
                    where: { id: task.id, status: task.status },
                    data: { status: "awaiting_approval" }
                });
            }
            return response("approval_required", task.id);
        }

        if (!Array.isArray(task.steps) || task.steps.length === 0) {
            const message = "Task has no persisted plan steps.";
            await prismaClient.agentTask.updateMany({
                where: { id: task.id, status: { in: ["planned", "execution_failed"] } },
                data: { status: "execution_failed", error: message, failedAt: now() }
            });
            return response("failed", task.id, { error: message });
        }

        const maxTaskAttempts = Number.isInteger(task.maxAttempts) && task.maxAttempts > 0
            ? task.maxAttempts
            : 3;
        const startsExecutionBudget = task.status === "planned" ||
            (task.status === "awaiting_approval" && !task.startedAt);
        const workerId = typeof options.workerId === "string" && options.workerId.trim()
            ? options.workerId.trim()
            : makeWorkerId();
        const leaseDurationMs = Number.isInteger(options.leaseDurationMs) && options.leaseDurationMs >= 1000
            ? options.leaseDurationMs
            : LEASE_DURATION_MS;
        const respectNextRunAt = options.respectNextRunAt === true;
        const leaseExpiresAt = new Date(now().getTime() + leaseDurationMs);

        if (task.attempts >= maxTaskAttempts && task.status !== "running" && !startsExecutionBudget) {
            const message = `Maximum task attempts (${maxTaskAttempts}) reached.`;
            await prismaClient.agentTask.updateMany({
                where: { id: task.id, status: { in: ["planned", "execution_failed", "awaiting_approval"] } },
                data: { status: "failed", error: message, failedAt: now() }
            });
            return response("failed", task.id, { error: message });
        }

        const claim = await prismaClient.agentTask.updateMany({
            where: {
                id: task.id,
                ...(startsExecutionBudget ? {} : { attempts: { lt: maxTaskAttempts } }),
                ...(respectNextRunAt ? { nextRunAt: { lte: now() } } : {}),
                OR: [
                    { status: { in: ["planned", "execution_failed", "awaiting_approval"] } },
                    {
                        status: "running",
                        OR: [
                            { leaseExpiresAt: { lte: now() } },
                            { leaseExpiresAt: null }
                        ]
                    }
                ]
            },
            data: {
                status: "running",
                workerId,
                leaseExpiresAt,
                attempts: startsExecutionBudget ? 1 : { increment: 1 },
                startedAt: task.startedAt || now(),
                error: null
            }
        });

        if (claim.count !== 1) {
            task = await readTask(taskId);
            const expiredRunningTask = task?.status === "running" &&
                (!task.leaseExpiresAt || task.leaseExpiresAt <= now());
            if (expiredRunningTask && task.attempts >= maxTaskAttempts) {
                const message = `Maximum task attempts (${maxTaskAttempts}) reached.`;
                await prismaClient.agentTask.updateMany({
                    where: {
                        id: task.id,
                        status: "running",
                        attempts: { gte: maxTaskAttempts },
                        OR: [
                            { leaseExpiresAt: null },
                            { leaseExpiresAt: { lte: now() } }
                        ]
                    },
                    data: {
                        status: "failed",
                        error: message,
                        failedAt: now(),
                        workerId: null,
                        leaseExpiresAt: null
                    }
                });
                return response("failed", taskId, { error: message });
            }
            return { kind: task?.status === "cancelled" ? "cancelled" : "in_progress", task };
        }

        try {
            task = await readTask(taskId);

            // Validate every remaining step before the first tool call. A corrupt or
            // legacy plan must not partially execute before its invalid step is found.
            for (const step of task.steps) {
                if (step.status === "completed") continue;
                try {
                    prepareToolInput(step);
                } catch (error) {
                    return await failTask(task, workerId, safeErrorMessage(error), step, "permanent");
                }
            }

            for (const plannedStep of task.steps) {
                const latestTask = await readTask(taskId);
                if (!latestTask || latestTask.status === "cancelled") {
                    return response("cancelled", taskId);
                }
                const step = latestTask.steps.find(current => current.id === plannedStep.id);
                if (!step) {
                    return await failTask(task, workerId, `Step ${plannedStep.stepNumber} is missing from the task.`, plannedStep, "permanent");
                }
                if (latestTask.requiresApproval && latestTask.approvalStatus !== "approved") {
                    await releaseTask(taskId, workerId, "awaiting_approval");
                    return response("approval_required", taskId, { stepNumber: step.stepNumber });
                }

                if (step.status === "completed") continue;
                if (step.status === "cancelled") return response("cancelled", taskId);
                if (!["pending", "retrying", "awaiting_approval", "running", "failed"].includes(step.status)) {
                return await failTask(task, workerId, `Unsupported step status: ${step.status}`, step, "permanent");
                }

                if (step.requiresApproval && step.approvalStatus !== "approved") {
                    return await pauseForApproval(task, step, workerId);
                }

                const execution = await executeStep(latestTask, step, workerId, leaseDurationMs);
                if (execution.kind === "completed" || execution.kind === "already_completed") continue;
                if (execution.kind === "cancelled") return response("cancelled", taskId);
                if (execution.kind === "lease_lost") {
                    const latest = await readTask(taskId);
                    if (latest?.status === "completed" && !getCompletedTaskIntegrityError(latest)) {
                        return { kind: "completed", task: latest };
                    }
                    return {
                        kind: latest?.status === "cancelled" ? "cancelled" : "in_progress",
                        task: latest
                    };
                }
                if (execution.kind === "rate_limited") {
                    const retryDelayMs = calculateRetryDelay({
                        attempt: Math.max(task.attempts, 1),
                        retryAfterMs: execution.retryAfterMs ?? execution.rateLimitDelayMs,
                        baseDelayMs: RATE_LIMIT_RETRY_DELAY_BASE_MS,
                        maxDelayMs: RATE_LIMIT_RETRY_DELAY_MAX_MS,
                        random
                    });
                    await releaseTask(
                        taskId,
                        workerId,
                        "execution_failed",
                        execution.error,
                        new Date(now().getTime() + retryDelayMs)
                    );
                    loggerInstance.warn("Task deferred after external rate limit", {
                        taskId,
                        stepNumber: execution.stepNumber,
                        toolName: step.toolName,
                        service: execution.service,
                        httpStatus: execution.httpStatus,
                        errorCategory: execution.errorCategory,
                        retryAfterMs: execution.retryAfterMs,
                        retryDelayMs
                    });
                    return response("rate_limited", taskId, {
                        error: execution.error,
                        errorCategory: execution.errorCategory,
                        httpStatus: execution.httpStatus,
                        service: execution.service,
                        retryAfterMs: execution.retryAfterMs,
                        retryDelayMs,
                        stepId: execution.stepId,
                        stepNumber: execution.stepNumber
                    });
                }
                if (execution.kind === "approval_required") {
                    return await pauseForApproval(task, step, workerId);
                }
                if (execution.kind === "in_progress") {
                    await releaseTask(taskId, workerId, "execution_failed", "Step is already being executed.");
                    return response("in_progress", taskId);
                }
                return await failTask(task, workerId, execution.error, step, execution.errorCategory);
            }

            const finalTask = await readTask(taskId);
            if (finalTask?.status === "cancelled") return { kind: "cancelled", task: finalTask };
            const allComplete = finalTask?.steps?.length > 0 &&
                finalTask.steps.every(step => step.status === "completed");
            if (!allComplete) {
                await releaseTask(taskId, workerId, "execution_failed", "Execution stopped before every step completed.");
                return response("failed", taskId, { error: "Execution stopped before every step completed." });
            }
            const unusableStep = finalTask.steps.find(
                step => !hasUsableStepOutput(step.output, step.toolName)
            );
            if (unusableStep) {
                return await failTask(
                    finalTask,
                    workerId,
                    `Step ${unusableStep.stepNumber} has no usable persisted output.`,
                    unusableStep,
                    "permanent"
                );
            }

            // Step outputs are already durable. Only finalize after the report is generated;
            // on a retry, reuse a report that may have been stored before an interrupted finalize.
            const report = isValidFinalReport(finalTask.result, finalTask.steps)
                ? finalTask.result
                : await createReport(finalTask, finalTask.steps);
            if (!isValidFinalReport(report, finalTask.steps)) {
                throw new Error("Final report is incomplete; task cannot be completed.");
            }
            const completedPlan = finalTask.plan && Array.isArray(finalTask.plan.steps)
                ? {
                    ...finalTask.plan,
                    steps: finalTask.plan.steps.map(planStep => {
                        const persistedStep = finalTask.steps.find(
                            step => step.stepNumber === planStep.stepNumber
                        );
                        return persistedStep
                            ? { ...planStep, status: persistedStep.status }
                            : planStep;
                    })
                }
                : finalTask.plan;
            const finalized = await prismaClient.agentTask.updateMany({
                where: { id: taskId, status: "running", workerId, leaseExpiresAt: { gt: now() } },
                data: {
                    result: report,
                    plan: completedPlan,
                    status: "completed",
                    progress: 100,
                    completedAt: now(),
                    workerId: null,
                    leaseExpiresAt: null,
                    error: null
                }
            });
            if (finalized.count !== 1) {
                const current = await readTask(taskId);
                if (current?.status === "cancelled") return { kind: "cancelled", task: current };
                return { kind: "in_progress", task: current };
            }
            return response("completed", taskId);
        } catch (error) {
            const message = safeErrorMessage(error);
            const permanentReportFailure = ["task_report_prompt", "task_report_output"].includes(error?.service) &&
                error?.errorCategory === "permanent";
            try {
                await withTaskLease(taskId, workerId, leaseDurationMs, transaction =>
                    transaction.agentTask.updateMany({
                        where: { id: taskId, status: "running", workerId },
                        data: {
                            status: permanentReportFailure ? "failed" : "execution_failed",
                            error: message,
                            failedAt: now(),
                            workerId: null,
                            leaseExpiresAt: null
                        }
                    })
                );
            } catch (persistenceError) {
                loggerInstance.error("Failed to persist task execution failure", {
                    taskId,
                    error: persistenceError
                });
            }
            loggerInstance.error("Task execution failed", { taskId, error });
            throw error;
        }
    }

    return { executeTask };
}

const defaultExecutionService = createTaskExecutionService();

module.exports = defaultExecutionService.executeTask;
module.exports.createTaskExecutionService = createTaskExecutionService;
module.exports.LEASE_DURATION_MS = LEASE_DURATION_MS;
