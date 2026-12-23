const prisma = require("../../database/prismaClient");

const OPENHANDS_EXECUTION_STATUSES = Object.freeze([
    "reserved", "creating", "created", "unknown", "running", "paused",
    "completed", "failed", "cancelled"
]);
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);
const MAX_FINAL_RESPONSE_BYTES = 20 * 1024;
const TRANSITIONS = Object.freeze({
    reserved: new Set(["creating", "cancelled"]),
    creating: new Set(["created", "unknown", "failed", "cancelled"]),
    created: new Set(["running", "unknown", "paused", "completed", "failed", "cancelled"]),
    unknown: new Set(["created", "running", "paused", "completed", "failed", "cancelled"]),
    running: new Set(["unknown", "paused", "completed", "failed", "cancelled"]),
    paused: new Set(["running", "unknown", "completed", "failed", "cancelled"]),
    completed: new Set(),
    failed: new Set(),
    cancelled: new Set()
});

class OpenHandsExecutionError extends Error {
    constructor(code, message) {
        super(message);
        this.name = "OpenHandsExecutionError";
        this.code = code;
    }
}

function validateFinalOutput(output) {
    if (!output || typeof output !== "object" || Array.isArray(output) ||
        Object.keys(output).length !== 1 || typeof output.response !== "string" ||
        !output.response.trim() || Buffer.byteLength(output.response, "utf8") > MAX_FINAL_RESPONSE_BYTES) {
        throw new OpenHandsExecutionError(
            "OPENHANDS_INVALID_OUTPUT",
            "Completed OpenHands output must contain one non-empty response string within the 20 KB limit."
        );
    }
    return { response: output.response };
}

function createOpenHandsExecutionStore({ prismaClient = prisma, now = () => new Date() } = {}) {
    async function getOwnedExecution(executionId, workerId) {
        if (typeof executionId !== "string" || !executionId.trim() ||
            typeof workerId !== "string" || !workerId.trim()) {
            throw new OpenHandsExecutionError("OPENHANDS_INVALID_INPUT", "Execution and worker identifiers are required.");
        }
        const execution = await prismaClient.openHandsExecution.findUnique({
            where: { id: executionId },
            include: { step: { include: { task: { select: { workerId: true, leaseExpiresAt: true } } } } }
        });
        if (!execution) throw new OpenHandsExecutionError("OPENHANDS_EXECUTION_NOT_FOUND", "OpenHands execution was not found.");
        const task = execution.step?.task;
        if (!task || task.workerId !== workerId || !(task.leaseExpiresAt instanceof Date) ||
            task.leaseExpiresAt <= now()) {
            throw new OpenHandsExecutionError("OPENHANDS_LEASE_LOST", "Worker no longer owns this task lease.");
        }
        return execution;
    }

    async function reserve({ stepId, idempotencyKey, workerId }) {
        if (typeof stepId !== "string" || !stepId.trim() ||
            typeof idempotencyKey !== "string" || !/^[a-f0-9-]{36}$/i.test(idempotencyKey) ||
            typeof workerId !== "string" || !workerId.trim()) {
            throw new OpenHandsExecutionError("OPENHANDS_INVALID_INPUT", "A step, UUID idempotency key, and worker are required.");
        }
        const step = await prismaClient.agentTaskStep.findUnique({
            where: { id: stepId },
            include: { task: { select: { workerId: true, leaseExpiresAt: true } } }
        });
        if (!step) throw new OpenHandsExecutionError("OPENHANDS_STEP_NOT_FOUND", "Task step was not found.");
        if (step.task?.workerId !== workerId || !(step.task.leaseExpiresAt instanceof Date) ||
            step.task.leaseExpiresAt <= now()) {
            throw new OpenHandsExecutionError("OPENHANDS_LEASE_LOST", "Worker no longer owns this task lease.");
        }

        const existing = await prismaClient.openHandsExecution.findUnique({ where: { stepId } });
        if (existing) {
            if (existing.idempotencyKey !== idempotencyKey) {
                throw new OpenHandsExecutionError("OPENHANDS_IDEMPOTENCY_CONFLICT", "This step is already bound to another execution key.");
            }
            return { created: false, execution: existing };
        }

        try {
            const execution = await prismaClient.openHandsExecution.create({
                data: { stepId, idempotencyKey, status: "reserved" }
            });
            return { created: true, execution };
        } catch (error) {
            if (error?.code !== "P2002") throw error;
            const raced = await prismaClient.openHandsExecution.findUnique({ where: { stepId } });
            if (raced?.idempotencyKey === idempotencyKey) return { created: false, execution: raced };
            throw new OpenHandsExecutionError("OPENHANDS_IDEMPOTENCY_CONFLICT", "A competing execution reservation already exists.");
        }
    }

    async function transition({ executionId, workerId, status, conversationId, errorCode, output }) {
        if (!OPENHANDS_EXECUTION_STATUSES.includes(status)) {
            throw new OpenHandsExecutionError("OPENHANDS_INVALID_STATUS", "Unsupported OpenHands execution status.");
        }
        if (conversationId !== undefined && conversationId !== null &&
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(conversationId)) {
            throw new OpenHandsExecutionError("OPENHANDS_INVALID_CONVERSATION_ID", "Conversation identifier is invalid.");
        }
        if (errorCode !== undefined && errorCode !== null &&
            (typeof errorCode !== "string" || !/^[A-Z0-9_]{1,80}$/.test(errorCode))) {
            throw new OpenHandsExecutionError("OPENHANDS_INVALID_INPUT", "Error code must be a short sanitized code.");
        }

        const current = await getOwnedExecution(executionId, workerId);
        const normalizedOutput = output === undefined ? undefined : validateFinalOutput(output);
        if (normalizedOutput && status !== "completed") {
            throw new OpenHandsExecutionError("OPENHANDS_INVALID_OUTPUT", "OpenHands output may only be stored with the completed state.");
        }
        if (current.output && normalizedOutput &&
            (current.output.response !== normalizedOutput.response)) {
            throw new OpenHandsExecutionError("OPENHANDS_OUTPUT_CONFLICT", "The completed OpenHands output is immutable.");
        }
        const outputRecovery = current.status === "completed" && status === "completed" &&
            Boolean(normalizedOutput) && !current.output;
        if (!TRANSITIONS[current.status]?.has(status) && !outputRecovery) {
            if (current.status === status && (!conversationId || current.conversationId === conversationId)) {
                if (normalizedOutput && current.output) {
                    return { changed: false, execution: current };
                }
                return { changed: false, execution: current };
            }
            throw new OpenHandsExecutionError("OPENHANDS_INVALID_TRANSITION", "OpenHands execution state transition is not allowed.");
        }
        if (status === "completed" && current.status !== "completed" && !normalizedOutput && !current.output) {
            throw new OpenHandsExecutionError("OPENHANDS_OUTPUT_REQUIRED", "A completed OpenHands execution must persist its final output.");
        }
        if (conversationId && current.conversationId && current.conversationId !== conversationId) {
            throw new OpenHandsExecutionError("OPENHANDS_CONVERSATION_CONFLICT", "Execution is already linked to another conversation.");
        }
        if (status === "created" && !conversationId && !current.conversationId) {
            throw new OpenHandsExecutionError("OPENHANDS_CONVERSATION_REQUIRED", "Created executions must be linked to a server-issued conversation ID.");
        }
        if (status === "creating" && current.conversationId) {
            throw new OpenHandsExecutionError("OPENHANDS_CONVERSATION_CONFLICT", "A linked conversation cannot be recreated.");
        }

        const timestamp = now();
        const updated = await prismaClient.openHandsExecution.updateMany({
            where: {
                id: executionId,
                status: current.status,
                step: {
                    is: {
                        task: {
                            is: {
                                workerId,
                                leaseExpiresAt: { gt: timestamp }
                            }
                        }
                    }
                }
            },
            data: {
                status,
                ...(conversationId ? { conversationId } : {}),
                lastErrorCode: errorCode || null,
                ...(normalizedOutput ? { output: normalizedOutput } : {}),
                lastSyncedAt: timestamp,
                ...(status === "running" && !current.startedAt ? { startedAt: timestamp } : {}),
                ...(TERMINAL_STATUSES.has(status) ? { finishedAt: timestamp } : {})
            }
        });
        if (updated.count !== 1) {
            throw new OpenHandsExecutionError("OPENHANDS_STATE_CONFLICT", "Execution state changed concurrently; reload before continuing.");
        }
        return {
            changed: true,
            execution: await prismaClient.openHandsExecution.findUnique({ where: { id: executionId } })
        };
    }

    async function getForStep(stepId) {
        if (typeof stepId !== "string" || !stepId.trim()) {
            throw new OpenHandsExecutionError("OPENHANDS_INVALID_INPUT", "Step identifier is required.");
        }
        return prismaClient.openHandsExecution.findUnique({ where: { stepId } });
    }

    return { reserve, transition, getForStep };
}

module.exports = {
    OPENHANDS_EXECUTION_STATUSES,
    OpenHandsExecutionError,
    createOpenHandsExecutionStore
};
