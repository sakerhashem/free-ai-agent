
const prisma = require("../database/prismaClient");
const {
    getCompletedTaskIntegrityError,
    hasUsableStepOutput,
    isUnboundLegacyReport,
    isValidFinalReport
} = require("./taskResultValidation");
const { logger } = require("./logger");
const { createTaskEvent } = require("./taskEventService");

const TERMINAL_STATUSES = ["completed", "failed", "cancelled"];

function annotateTaskIntegrity(task, loggerInstance = logger) {
    if (!task) return task;
    task = sanitizeTaskAttachments(task);
    if (task.status !== "completed") return task;
    let error;
    let legacyUnverified = false;
    try {
        error = getCompletedTaskIntegrityError(task);
        legacyUnverified = Boolean(error &&
            isUnboundLegacyReport(task.result) &&
            isValidFinalReport(task.result, task.steps));
    } catch (validationError) {
        loggerInstance.warn("Completed task integrity validation failed", {
            taskId: typeof task.id === "string" ? task.id : undefined,
            errorName: typeof validationError?.name === "string" ? validationError.name : "Error",
            errorCode: typeof validationError?.code === "string" ? validationError.code : undefined
        });
        error = "Completed task integrity could not be verified.";
    }
    return {
        ...task,
        integrity: error
            ? {
                valid: false,
                status: legacyUnverified ? "legacy-unverified" : "inconsistent",
                error
            }
            : { valid: true, status: "consistent" }
    };
}

function sanitizeTaskAttachments(task) {
    if (!task || !Array.isArray(task.attachments)) return task;
    return {
        ...task,
        attachments: task.attachments.map(file => {
            if (!file || typeof file !== "object") return file;
            const { content, ...metadata } = file;
            return metadata;
        })
    };
}

function createAgentTaskService({ prismaClient = prisma, now = () => new Date(), loggerInstance = logger } = {}) {
async function createAgentTask({ title, description, priority = 0, projectId = null, autoRun = false, requiresApproval = false, scheduledAt = null } = {}) {
    if (typeof description !== "string" || !description.trim()) {
        throw new TypeError("Task description is required.");
    }

    const cleanDescription = description.trim();

    if (cleanDescription.length > 10000) {
        throw new TypeError("Task description cannot exceed 10000 characters.");
    }

    const cleanTitle =
        typeof title === "string" && title.trim()
            ? title.trim()
            : cleanDescription.slice(0, 160);

    if (cleanTitle.length > 160) {
        throw new TypeError("Task title cannot exceed 160 characters.");
    }

    if (!Number.isInteger(priority) || priority < 0 || priority > 10) {
        throw new TypeError("Priority must be an integer between 0 and 10.");
    }
    if (typeof autoRun !== "boolean") throw new TypeError("Automatic execution preference must be a boolean.");
    if (typeof requiresApproval !== "boolean") throw new TypeError("Approval preference must be a boolean.");

    let nextRunAt = now();
    if (scheduledAt !== null && scheduledAt !== undefined && scheduledAt !== "") {
        if (typeof scheduledAt !== "string") throw new TypeError("Scheduled start must be a valid ISO date string.");
        const parsedSchedule = new Date(scheduledAt);
        if (Number.isNaN(parsedSchedule.getTime())) throw new TypeError("Scheduled start must be a valid date.");
        if (parsedSchedule.getTime() <= now().getTime()) throw new TypeError("Scheduled start must be in the future.");
        if (!autoRun) throw new TypeError("Automatic execution must be enabled to schedule a task.");
        nextRunAt = parsedSchedule;
    }

    if (projectId !== null && (typeof projectId !== "string" || !projectId.trim())) {
        throw new TypeError("Project id must be a non-empty string.");
    }
    if (projectId) {
        const project = await prismaClient.agentProject.findUnique({ where: { id: projectId }, select: { id: true } });
        if (!project) throw new TypeError("Selected project does not exist.");
    }

    const createdTask = await prismaClient.agentTask.create({
        data: {
            title: cleanTitle,
            description: cleanDescription,
            priority,
            autoRun,
            requiresApproval,
            approvalStatus: requiresApproval ? "pending" : "not_required",
            nextRunAt,
            ...(projectId ? { projectId } : {})
        },
        include: {
            steps: true,
            project: { select: { id: true, name: true } }
        }
    });
    await createTaskEvent(createdTask.id, "task_created", "Task created.", {
        autoRun: createdTask.autoRun,
        scheduledAt: scheduledAt ? nextRunAt.toISOString() : null,
        requiresApproval: createdTask.requiresApproval,
        projectId: createdTask.projectId || null
    }, prismaClient);
    return createdTask;
}

async function getAgentTasks({ limit = 20, status } = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);

    const tasks = await prismaClient.agentTask.findMany({
        where: status ? { status } : undefined,
        orderBy: [
            { priority: "desc" },
            { createdAt: "desc" }
        ],
        take: safeLimit,
        include: { steps: { orderBy: { stepNumber: "asc" } }, project: { select: { id: true, name: true } } }
    });
    return tasks.map(task => sanitizeTaskAttachments(annotateTaskIntegrity(task, loggerInstance)));
}

async function getAgentTask(id) {
    const task = await prismaClient.agentTask.findUnique({
        where: { id },
        include: {
            steps: {
                orderBy: {
                    stepNumber: "asc"
                },
                include: {
                    openHandsExecution: {
                        select: {
                            status: true,
                            lastErrorCode: true,
                            lastSyncedAt: true,
                            startedAt: true,
                            finishedAt: true,
                            updatedAt: true
                        }
                    }
                }
            },
            project: { select: { id: true, name: true } },
            events: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100 }
        }
    });
    return sanitizeTaskAttachments(annotateTaskIntegrity(task, loggerInstance));
}

async function cancelAgentTask(id) {
    const result = await prismaClient.$transaction(async transaction => {
        const task = await transaction.agentTask.findUnique({
            where: { id }
        });

        if (!task) {
            return { kind: "not_found" };
        }

        if (TERMINAL_STATUSES.includes(task.status)) {
            return {
                kind: "already_finished",
                task: sanitizeTaskAttachments(task)
            };
        }

        const cancellation = await transaction.agentTask.updateMany({
            where: { id, status: { notIn: TERMINAL_STATUSES } },
            data: {
                status: "cancelled",
                completedAt: now(),
                workerId: null,
                leaseExpiresAt: null
            }
        });
        if (cancellation.count !== 1) {
            const latestTask = await transaction.agentTask.findUnique({ where: { id } });
            if (!latestTask) return { kind: "not_found" };
            if (TERMINAL_STATUSES.includes(latestTask.status)) {
                return { kind: "already_finished", task: annotateTaskIntegrity(latestTask, loggerInstance) };
            }
            return { kind: "in_progress", task: sanitizeTaskAttachments(latestTask) };
        }

        await transaction.agentTaskStep.updateMany({
            where: {
                taskId: id,
                status: {
                    in: ["pending", "running", "retrying", "awaiting_approval"]
                }
            },
            data: {
                status: "cancelled"
            }
        });

        const updatedTask = await transaction.agentTask.findUnique({ where: { id } });
        return { kind: "cancelled", task: sanitizeTaskAttachments(updatedTask) };
    });
    if (result.kind === "cancelled") {
        await createTaskEvent(id, "task_cancelled", "Task cancelled by a user.", undefined, prismaClient);
    }
    return result;
}

async function retryAgentTask(id) {
    const result = await prismaClient.$transaction(async transaction => {
        const task = await transaction.agentTask.findUnique({
            where: { id },
            include: { steps: true }
        });

        if (!task) {
            return { kind: "not_found" };
        }

        // A task with active worker ownership (valid lease) cannot be retried,
        // regardless of its status. A worker may hold a lease on a task whose
        // status is already execution_failed while still finishing a step.
        const hasActiveLease = task.workerId && task.leaseExpiresAt && task.leaseExpiresAt > now();
        if (hasActiveLease) {
            return {
                kind: "in_progress",
                task: annotateTaskIntegrity(task, loggerInstance)
            };
        }

        const retryableStatuses = ["failed", "execution_failed"];
        if (!retryableStatuses.includes(task.status)) {
            return {
                kind: "not_retryable",
                task: annotateTaskIntegrity(task, loggerInstance)
            };
        }

        const allStepsCompleted = task.steps.length > 0 &&
            task.steps.every(step => step.status === "completed");
        const allOutputsValid = allStepsCompleted &&
            task.steps.every(step => hasUsableStepOutput(step.output, step.toolName));

        const currentTime = now();
        const persistedRetryAt = task.nextRunAt instanceof Date
            ? task.nextRunAt
            : new Date(task.nextRunAt || 0);
        // Preserve a provider Retry-After/cooldown already persisted by execution.
        // A user retry may reset task attempts, but must never make the task runnable early.
        const nextRunAt = persistedRetryAt > currentTime ? persistedRetryAt : currentTime;

        const updatedTask = await transaction.agentTask.update({
            where: { id },
            data: {
                status: "planned",
                attempts: 0,
                error: null,
                workerId: null,
                leaseExpiresAt: null,
                nextRunAt,
                result: allOutputsValid ? task.result : null,
                startedAt: null,
                completedAt: null,
                failedAt: null
            }
        });

        await transaction.agentTaskStep.updateMany({
            where: {
                taskId: id,
                status: { not: "completed" }
            },
            data: {
                status: "pending",
                attempts: 0,
                error: null,
                output: null,
                startedAt: null,
                completedAt: null
            }
        });

        return {
            kind: "retried",
            task: sanitizeTaskAttachments(await transaction.agentTask.findUnique({
                where: { id },
                include: { steps: { orderBy: { stepNumber: "asc" } } }
            }))
        };
    });
    if (result.kind === "retried") {
        await createTaskEvent(id, "task_retried", "Task retry requested by a user.", undefined, prismaClient);
    }
    return result;
}

async function updateAgentTask(id, { title, description, priority, projectId, autoRun, requiresApproval } = {}) {
    return prismaClient.$transaction(async transaction => {
        const task = await transaction.agentTask.findUnique({
            where: { id },
            include: { steps: true, project: { select: { id: true, name: true } } }
        });

        if (!task) {
            return { kind: "not_found" };
        }

        // A task with active worker ownership (valid lease) cannot be edited,
        // regardless of its status. A planner or worker may hold a lease on a
        // task whose status is not running.
        const hasActiveLease = task.workerId && task.leaseExpiresAt && task.leaseExpiresAt > now();
        if (hasActiveLease) {
            return {
                kind: "in_progress",
                task: annotateTaskIntegrity(task, loggerInstance)
            };
        }

        if (TERMINAL_STATUSES.includes(task.status)) {
            return {
                kind: "already_finished",
                task: annotateTaskIntegrity(task, loggerInstance)
            };
        }

        const cleanTitle = typeof title === "string" && title.trim()
            ? title.trim()
            : task.title;
        if (cleanTitle.length > 160) {
            throw new TypeError("Task title cannot exceed 160 characters.");
        }

        let cleanDescription = task.description;
        let descriptionChanged = false;
        if (typeof description === "string" && description.trim()) {
            cleanDescription = description.trim();
            if (cleanDescription.length > 10000) {
                throw new TypeError("Task description cannot exceed 10000 characters.");
            }
            descriptionChanged = cleanDescription !== task.description;
        }

        let cleanPriority = task.priority;
        if (priority !== undefined && priority !== null && priority !== "") {
            const parsed = Number(priority);
            if (!Number.isInteger(parsed) || parsed < 0 || parsed > 10) {
                throw new TypeError("Priority must be an integer between 0 and 10.");
            }
            cleanPriority = parsed;
        }

        const updateData = {
            title: cleanTitle,
            priority: cleanPriority,
            workerId: null,
            leaseExpiresAt: null
        };

        if (autoRun !== undefined) {
            if (typeof autoRun !== "boolean") throw new TypeError("Automatic execution preference must be a boolean.");
            updateData.autoRun = autoRun;
        }

        if (requiresApproval !== undefined) {
            if (typeof requiresApproval !== "boolean") throw new TypeError("Approval preference must be a boolean.");
            if (requiresApproval !== task.requiresApproval) {
                updateData.requiresApproval = requiresApproval;
                updateData.approvalStatus = requiresApproval ? "pending" : "not_required";
                if (task.plan && !descriptionChanged) updateData.status = requiresApproval ? "awaiting_approval" : (task.status === "awaiting_approval" ? "planned" : task.status);
            }
        }

        if (projectId !== undefined) {
            if (projectId !== null && (typeof projectId !== "string" || !projectId.trim())) {
                throw new TypeError("Project id must be null or a non-empty string.");
            }
            if (projectId) {
                const project = await transaction.agentProject.findUnique({
                    where: { id: projectId },
                    select: { id: true }
                });
                if (!project) throw new TypeError("Selected project does not exist.");
            }
            if (projectId !== task.projectId) updateData.projectId = projectId;
        }

        if (descriptionChanged) {
            updateData.description = cleanDescription;
            updateData.status = "queued";
            updateData.plan = null;
            updateData.attempts = 0;
            updateData.startedAt = null;
            updateData.error = null;
            await transaction.agentTaskStep.deleteMany({ where: { taskId: id } });
        }

        const updatedTask = await transaction.agentTask.update({
            where: { id },
            data: updateData,
            include: { steps: { orderBy: { stepNumber: "asc" } }, project: { select: { id: true, name: true } } }
        });

        return {
            kind: "updated",
            task: annotateTaskIntegrity(updatedTask, loggerInstance)
        };
    });
}

async function approveAgentTask(id) {
    const result = await prismaClient.$transaction(async transaction => {
        const task = await transaction.agentTask.findUnique({ where: { id } });
        if (!task) return { kind: "not_found" };
        if (!task.requiresApproval) return { kind: "not_required", task: sanitizeTaskAttachments(task) };
        if (task.approvalStatus === "approved") return { kind: "already_approved", task: sanitizeTaskAttachments(task) };
        if (task.status !== "awaiting_approval") return { kind: "not_awaiting_approval", task: sanitizeTaskAttachments(task) };
        const hasActiveLease = task.workerId && task.leaseExpiresAt && task.leaseExpiresAt > now();
        if (hasActiveLease) return { kind: "in_progress", task: sanitizeTaskAttachments(task) };
        const updated = await transaction.agentTask.updateMany({
            where: { id, status: "awaiting_approval", requiresApproval: true, approvalStatus: "pending" },
            data: { approvalStatus: "approved", status: "planned", nextRunAt: now(), workerId: null, leaseExpiresAt: null }
        });
        if (updated.count !== 1) {
            const latest = await transaction.agentTask.findUnique({ where: { id } });
            if (!latest) return { kind: "not_found" };
            if (latest.approvalStatus === "approved") return { kind: "already_approved", task: sanitizeTaskAttachments(latest) };
            return { kind: "not_awaiting_approval", task: sanitizeTaskAttachments(latest) };
        }
        return { kind: "approved", task: sanitizeTaskAttachments(await transaction.agentTask.findUnique({ where: { id } })) };
    });
    if (result.kind === "approved") await createTaskEvent(id, "task_approved", "Task approved by a user.", undefined, prismaClient);
    return result;
}

async function requireAgentTaskStepApproval(taskId, stepNumber) {
    if (!Number.isInteger(stepNumber) || stepNumber < 1) throw new TypeError("Step number must be a positive integer.");
    const result = await prismaClient.$transaction(async transaction => {
        const task = await transaction.agentTask.findUnique({ where: { id: taskId }, include: { steps: { orderBy: { stepNumber: "asc" } } } });
        if (!task) return { kind: "not_found" };
        if (task.status === "running") return { kind: "in_progress", task: sanitizeTaskAttachments(task) };
        const editableStatuses = ["planned", "awaiting_approval", "execution_failed"];
        if (!editableStatuses.includes(task.status)) return { kind: "not_editable", task: sanitizeTaskAttachments(task) };
        // Touch the task row conditionally inside this transaction. This serializes
        // approval changes against a worker claiming the same task.
        const ownershipGuard = await transaction.agentTask.updateMany({
            where: { id: taskId, status: { in: editableStatuses }, OR: [{ workerId: null }, { leaseExpiresAt: null }, { leaseExpiresAt: { lte: now() } }] },
            data: { updatedAt: now() }
        });
        if (ownershipGuard.count !== 1) return { kind: "in_progress", task: sanitizeTaskAttachments(task) };
        const step = (task.steps || []).find(item => item.stepNumber === stepNumber);
        if (!step) return { kind: "step_not_found", task: sanitizeTaskAttachments(task) };
        if (step.requiresApproval && step.approvalStatus === "pending") return { kind: "already_required", task: sanitizeTaskAttachments(task) };
        if (!["pending", "retrying", "awaiting_approval"].includes(step.status)) return { kind: "step_not_editable", task: sanitizeTaskAttachments(task) };
        const updated = await transaction.agentTaskStep.updateMany({
            where: { id: step.id, taskId, status: { in: ["pending", "retrying", "awaiting_approval"] } },
            data: { requiresApproval: true, approvalStatus: "pending" }
        });
        if (updated.count !== 1) return { kind: "step_not_editable", task: sanitizeTaskAttachments(task) };
        return { kind: "required", task: sanitizeTaskAttachments(await transaction.agentTask.findUnique({ where: { id: taskId }, include: { steps: { orderBy: { stepNumber: "asc" } } } })) };
    });
    if (result.kind === "required") await createTaskEvent(taskId, "step_approval_required", `Step ${stepNumber} now requires approval.`, { stepNumber }, prismaClient);
    return result;
}

async function approveAgentTaskStep(taskId, stepNumber) {
    if (!Number.isInteger(stepNumber) || stepNumber < 1) throw new TypeError("Step number must be a positive integer.");
    const result = await prismaClient.$transaction(async transaction => {
        const task = await transaction.agentTask.findUnique({ where: { id: taskId }, include: { steps: { orderBy: { stepNumber: "asc" } } } });
        if (!task) return { kind: "not_found" };
        if (task.status === "running") return { kind: "in_progress", task: sanitizeTaskAttachments(task) };
        const editableStatuses = ["planned", "awaiting_approval", "execution_failed"];
        if (!editableStatuses.includes(task.status)) return { kind: "step_not_awaiting_approval", task: sanitizeTaskAttachments(task) };
        // Serialize the approval transition against worker task-lease acquisition.
        const ownershipGuard = await transaction.agentTask.updateMany({
            where: { id: taskId, status: { in: editableStatuses }, OR: [{ workerId: null }, { leaseExpiresAt: null }, { leaseExpiresAt: { lte: now() } }] },
            data: { updatedAt: now() }
        });
        if (ownershipGuard.count !== 1) return { kind: "in_progress", task: sanitizeTaskAttachments(task) };
        const step = (task.steps || []).find(item => item.stepNumber === stepNumber);
        if (!step) return { kind: "step_not_found", task: sanitizeTaskAttachments(task) };
        if (!step.requiresApproval) return { kind: "not_required", task: sanitizeTaskAttachments(task) };
        if (step.approvalStatus === "approved") return { kind: "already_approved", task: sanitizeTaskAttachments(task) };
        if (!["pending", "retrying", "awaiting_approval"].includes(step.status)) return { kind: "step_not_awaiting_approval", task: sanitizeTaskAttachments(task) };
        const updated = await transaction.agentTaskStep.updateMany({
            where: { id: step.id, taskId, requiresApproval: true, approvalStatus: "pending", status: { in: ["pending", "retrying", "awaiting_approval"] } },
            data: { approvalStatus: "approved", status: step.status === "awaiting_approval" ? "pending" : step.status }
        });
        if (updated.count !== 1) return { kind: "step_not_awaiting_approval", task: sanitizeTaskAttachments(task) };
        const remaining = await transaction.agentTaskStep.count({
            where: { taskId, requiresApproval: true, approvalStatus: { not: "approved" }, status: { not: "completed" } }
        });
        const taskGateApproved = !task.requiresApproval || task.approvalStatus === "approved";
        if (remaining === 0 && taskGateApproved && task.status === "awaiting_approval") {
            await transaction.agentTask.updateMany({ where: { id: taskId, status: "awaiting_approval" }, data: { status: "planned", nextRunAt: now(), workerId: null, leaseExpiresAt: null } });
        }
        return { kind: "approved", task: sanitizeTaskAttachments(await transaction.agentTask.findUnique({ where: { id: taskId }, include: { steps: { orderBy: { stepNumber: "asc" } } } })) };
    });
    if (result.kind === "approved") await createTaskEvent(taskId, "step_approved", `Step ${stepNumber} approved by a user.`, { stepNumber }, prismaClient);
    return result;
}

async function deleteAgentTask(id) {
    return prismaClient.$transaction(async transaction => {
        const task = await transaction.agentTask.findUnique({
            where: { id },
            include: { steps: true }
        });

        if (!task) {
            return { kind: "not_found" };
        }

        // Prevent deletion while a worker holds active ownership (valid lease),
        // regardless of the task status. A worker may hold a lease on a task
        // whose status is already execution_failed while still finishing a step.
        const hasActiveLease = task.workerId && task.leaseExpiresAt && task.leaseExpiresAt > now();
        const hasActiveStep = (task.steps || []).some(step =>
            ["running", "retrying"].includes(step.status)
        );
        if (hasActiveLease || hasActiveStep) {
            return {
                kind: "in_progress",
                task: sanitizeTaskAttachments(task)
            };
        }

        if (!TERMINAL_STATUSES.includes(task.status)) {
            await transaction.agentTask.update({
                where: { id },
                data: {
                    status: "cancelled",
                    completedAt: now(),
                    workerId: null,
                    leaseExpiresAt: null
                }
            });
            await transaction.agentTaskStep.updateMany({
                where: {
                    taskId: id,
                    status: { in: ["pending", "running", "retrying", "awaiting_approval"] }
                },
                data: { status: "cancelled" }
            });
        }

        await transaction.agentTask.delete({
            where: { id }
        });

        return { kind: "deleted", task: sanitizeTaskAttachments(task) };
    });
}

return {
    createAgentTask,
    getAgentTasks,
    getAgentTask,
    cancelAgentTask,
    retryAgentTask,
    updateAgentTask,
    approveAgentTask,
    requireAgentTaskStepApproval,
    approveAgentTaskStep,
    deleteAgentTask
};
}

const defaultTaskService = createAgentTaskService();

module.exports = {
    ...defaultTaskService,
    createAgentTaskService,
    annotateTaskIntegrity
};
