
const prisma = require("../database/prismaClient");
const { getCompletedTaskIntegrityError } = require("./taskResultValidation");
const { logger } = require("./logger");

const TERMINAL_STATUSES = ["completed", "failed", "cancelled"];

function annotateTaskIntegrity(task, loggerInstance = logger) {
    if (!task || task.status !== "completed") return task;
    let error;
    try {
        error = getCompletedTaskIntegrityError(task);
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
            ? { valid: false, status: "inconsistent", error }
            : { valid: true, status: "consistent" }
    };
}

function createAgentTaskService({ prismaClient = prisma, now = () => new Date(), loggerInstance = logger } = {}) {
async function createAgentTask({ title, description, priority = 0 } = {}) {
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

    return prismaClient.agentTask.create({
        data: {
            title: cleanTitle,
            description: cleanDescription,
            priority
        },
        include: {
            steps: true
        }
    });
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
        include: { steps: { orderBy: { stepNumber: "asc" } } }
    });
    return tasks.map(task => annotateTaskIntegrity(task, loggerInstance));
}

async function getAgentTask(id) {
    const task = await prismaClient.agentTask.findUnique({
        where: { id },
        include: {
            steps: {
                orderBy: {
                    stepNumber: "asc"
                }
            }
        }
    });
    return annotateTaskIntegrity(task, loggerInstance);
}

async function cancelAgentTask(id) {
    return prismaClient.$transaction(async transaction => {
        const task = await transaction.agentTask.findUnique({
            where: { id }
        });

        if (!task) {
            return { kind: "not_found" };
        }

        if (TERMINAL_STATUSES.includes(task.status)) {
            return {
                kind: "already_finished",
                task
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
            return { kind: "in_progress", task: latestTask };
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
        return { kind: "cancelled", task: updatedTask };
    });
}

return {
    createAgentTask,
    getAgentTasks,
    getAgentTask,
    cancelAgentTask
};
}

const defaultTaskService = createAgentTaskService();

module.exports = {
    ...defaultTaskService,
    createAgentTaskService,
    annotateTaskIntegrity
};
