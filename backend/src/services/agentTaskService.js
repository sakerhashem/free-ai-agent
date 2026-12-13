
const prisma = require("../database/prismaClient");

const TERMINAL_STATUSES = ["completed", "failed", "cancelled"];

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

    return prisma.agentTask.create({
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

    return prisma.agentTask.findMany({
        where: status ? { status } : undefined,
        orderBy: [
            { priority: "desc" },
            { createdAt: "desc" }
        ],
        take: safeLimit
    });
}

async function getAgentTask(id) {
    return prisma.agentTask.findUnique({
        where: { id },
        include: {
            steps: {
                orderBy: {
                    stepNumber: "asc"
                }
            }
        }
    });
}

async function cancelAgentTask(id) {
    return prisma.$transaction(async transaction => {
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

        const updatedTask = await transaction.agentTask.update({
            where: { id },
            data: {
                status: "cancelled",
                completedAt: new Date(),
                workerId: null,
                leaseExpiresAt: null
            }
        });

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

        return {
            kind: "cancelled",
            task: updatedTask
        };
    });
}

module.exports = {
    createAgentTask,
    getAgentTasks,
    getAgentTask,
    cancelAgentTask
};
