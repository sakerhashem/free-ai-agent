const prisma = require("../database/prismaClient");
const { logger } = require("./logger");

const EVENT_TYPES = Object.freeze([
    "task_created",
    "task_cancelled",
    "task_retried",
    "task_approved",
    "step_approval_required",
    "step_approved",
    "task_planned",
    "task_started",
    "step_started",
    "step_completed",
    "step_failed",
    "task_completed",
    "task_failed"
]);

function cleanMetadata(metadata) {
    if (metadata === undefined || metadata === null) return undefined;
    const serialized = JSON.stringify(metadata);
    if (serialized === undefined || Buffer.byteLength(serialized) > 4000) {
        throw new TypeError("Task event metadata exceeds the 4 KB limit.");
    }
    return JSON.parse(serialized);
}

async function createTaskEvent(taskId, type, message, metadata, client = prisma) {
    if (typeof taskId !== "string" || !taskId.trim()) throw new TypeError("Task id is required.");
    if (!EVENT_TYPES.includes(type)) throw new TypeError("Unsupported task event type.");
    if (typeof message !== "string" || !message.trim() || message.length > 240) {
        throw new TypeError("Task event message must contain 1 to 240 characters.");
    }
    if (!client.agentTaskEvent || typeof client.agentTaskEvent.create !== "function") return null;
    try {
        return await client.agentTaskEvent.create({
            data: {
                taskId,
                type,
                message: message.trim(),
                ...(metadata === undefined || metadata === null ? {} : { metadata: cleanMetadata(metadata) })
            }
        });
    } catch (error) {
        // Activity logging must never block task creation, planning, approval, or execution.
        logger.warn("Task activity event could not be persisted", {
            taskId,
            eventType: type,
            errorName: typeof error?.name === "string" ? error.name : "Error"
        });
        return null;
    }
}

async function listTaskEvents(taskId, { limit = 100, before } = {}, client = prisma) {
    const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 100);
    return client.agentTaskEvent.findMany({
        where: {
            taskId,
            ...(before instanceof Date && !Number.isNaN(before.getTime()) ? { createdAt: { lt: before } } : {})
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: safeLimit
    });
}

module.exports = { EVENT_TYPES, createTaskEvent, listTaskEvents };
