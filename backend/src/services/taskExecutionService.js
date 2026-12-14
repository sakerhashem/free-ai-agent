const { randomUUID } = require("node:crypto");
const prisma = require("../database/prismaClient");
const { SAFE_TOOLS } = require("./taskTools");
const createFinalReport = require("./taskReportService");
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

function safeErrorMessage(error) {
    return String(error?.message || "Step execution failed.").slice(0, 2000);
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

    async function releaseTask(taskId, workerId, status, error = null, nextRunAt = null) {
        await prismaClient.agentTask.updateMany({
            where: { id: taskId, status: "running", workerId },
            data: {
                status,
                error,
                workerId: null,
                leaseExpiresAt: null,
                ...(nextRunAt ? { nextRunAt } : {}),
                ...(["execution_failed", "failed"].includes(status) ? { failedAt: now() } : {})
            }
        });
    }

    async function updateProgress(taskId, workerId, totalSteps, error = null, leaseDurationMs = LEASE_DURATION_MS) {
        const completedSteps = await prismaClient.agentTaskStep.count({
            where: { taskId, status: "completed" }
        });
        const progress = totalSteps === 0
            ? 0
            : Math.floor((completedSteps / totalSteps) * 100);

        return prismaClient.agentTask.updateMany({
            where: { id: taskId, status: "running", workerId },
            data: {
                progress,
                error,
                leaseExpiresAt: new Date(now().getTime() + leaseDurationMs)
            }
        });
    }

    async function pauseForApproval(task, step, workerId) {
        await prismaClient.agentTaskStep.updateMany({
            where: { id: step.id, status: { in: ["pending", "retrying", "running"] } },
            data: { status: "awaiting_approval" }
        });
        await releaseTask(task.id, workerId, "awaiting_approval", null);
        return response("approval_required", task.id, { stepNumber: step.stepNumber });
    }

    async function failTask(task, workerId, message, step = null, errorCategory = "permanent") {
        if (step) {
            await prismaClient.agentTaskStep.updateMany({
                where: { id: step.id, status: { in: ["pending", "retrying", "running", "awaiting_approval", "failed"] } },
                data: {
                    status: "failed",
                    error: message,
                    completedAt: now()
                }
            });
        }
        const terminal = ["permanent", "retry_exhausted"].includes(errorCategory);
        await releaseTask(task.id, workerId, terminal ? "failed" : "execution_failed", message);
        return response("failed", task.id, {
            ...(step ? { stepNumber: step.stepNumber } : {}),
            error: message,
            errorCategory
        });
    }

    function prepareToolInput(step) {
        if (typeof step.toolName !== "string" || !Object.hasOwn(tools, step.toolName)) {
            throw new TypeError(`Tool is not allowed: ${String(step.toolName)}`);
        }

        const tool = tools[step.toolName];
        const input = step.input ?? (
            step.toolName === "web_search"
                ? { query: step.description }
                : step.toolName === "analyze_text"
                    ? { text: step.description }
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
            prepared = prepareToolInput(step);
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
                await prismaClient.agentTaskStep.updateMany({
                    where: { id: step.id, status: { in: ["pending", "retrying", "running"] } },
                    data: { status: "cancelled" }
                });
                return { kind: "cancelled" };
            }

            if (latestTask.requiresApproval && latestTask.approvalStatus !== "approved") {
                return { kind: "approval_required", step };
            }

            const claim = await prismaClient.agentTaskStep.updateMany({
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
            });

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
                if (serializedOutput === undefined || Buffer.byteLength(serializedOutput) > MAX_OUTPUT_BYTES) {
                    throw new Error("Tool output is invalid or exceeds the storage limit.");
                }

                const latestAfterTool = await readTask(task.id, false);
                if (!latestAfterTool || latestAfterTool.status === "cancelled") {
                    await prismaClient.agentTaskStep.updateMany({
                        where: { id: step.id, status: "running" },
                        data: { status: "cancelled", output, completedAt: now() }
                    });
                    return { kind: "cancelled" };
                }

                const completed = await prismaClient.agentTaskStep.updateMany({
                    where: { id: step.id, status: "running" },
                    data: { status: "completed", output, error: null, completedAt: now() }
                });
                if (completed.count !== 1) return { kind: "cancelled" };

                const progressUpdate = await updateProgress(
                    task.id,
                    workerId,
                    task.steps.length,
                    null,
                    leaseDurationMs
                );
                if (progressUpdate.count !== 1) return { kind: "cancelled" };
                return { kind: "completed" };
            } catch (error) {
                const message = safeErrorMessage(error);
                const classification = classifyExternalError(error);
                const retrying = classification.retryable && attempts < maxAttempts;
                const retryAfterMs = getRetryAfterMs(error, now().getTime());

                await prismaClient.agentTaskStep.updateMany({
                    where: { id: step.id, status: "running" },
                    data: {
                        status: retrying ? "retrying" : "failed",
                        error: message,
                        ...(retrying ? {} : { completedAt: now() })
                    }
                });
                await updateProgress(task.id, workerId, task.steps.length, message, leaseDurationMs);

                if (classification.category === "rate_limited" && retrying) {
                    return {
                        kind: "rate_limited",
                        error: message,
                        errorCategory: classification.category,
                        httpStatus: classification.status,
                        service: error.service || (step.toolName === "web_search" ? "Wikipedia API" : null),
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
        if (task.status === "completed") return { kind: "completed", task };
        if (task.status === "running" && task.leaseExpiresAt && task.leaseExpiresAt > now()) {
            return { kind: "in_progress", task };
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
            for (const step of task.steps) {
                const latestTask = await readTask(taskId, false);
                if (!latestTask || latestTask.status === "cancelled") {
                    return response("cancelled", taskId);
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

                const execution = await executeStep(task, step, workerId, leaseDurationMs);
                if (execution.kind === "completed" || execution.kind === "already_completed") continue;
                if (execution.kind === "cancelled") return response("cancelled", taskId);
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
            const allComplete = finalTask?.steps?.every(step => step.status === "completed");
            if (!allComplete) {
                await releaseTask(taskId, workerId, "execution_failed", "Execution stopped before every step completed.");
                return response("failed", taskId, { error: "Execution stopped before every step completed." });
            }

            // Step outputs are already durable. Only finalize after the report is generated;
            // on a retry, reuse a report that may have been stored before an interrupted finalize.
            const report = finalTask.result?.format === "task-final-report-v1"
                ? finalTask.result
                : await createReport(finalTask, finalTask.steps);
            const finalized = await prismaClient.agentTask.updateMany({
                where: { id: taskId, status: "running", workerId },
                data: {
                    result: report,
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
            const permanentReportPromptFailure = error?.service === "task_report_prompt" &&
                error?.errorCategory === "permanent";
            try {
                await prismaClient.agentTask.updateMany({
                    where: { id: taskId, status: "running", workerId },
                    data: {
                        status: permanentReportPromptFailure ? "failed" : "execution_failed",
                        error: message,
                        failedAt: now(),
                        workerId: null,
                        leaseExpiresAt: null
                    }
                });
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
