const { createTaskLeaseHeartbeat, DEFAULT_INTERVAL_MS } = require("./taskLeaseHeartbeat");

const UPSTREAM_STATUSES = new Set([
    "idle",
    "running",
    "paused",
    "waiting_for_confirmation",
    "finished",
    "error",
    "stuck",
    "deleting"
]);
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);
const DEFAULT_POLL_INTERVAL_MS = 2000;
const MAX_POLL_INTERVAL_MS = 30000;
const DEFAULT_MAX_EXECUTION_MS = 10 * 60 * 1000;
const MAX_EXECUTION_MS = 30 * 60 * 1000;
const MAX_FINAL_RESPONSE_BYTES = 20 * 1024;

class OpenHandsRunnerError extends Error {
    constructor(code, message, cause) {
        super(message, cause ? { cause } : undefined);
        this.name = "OpenHandsRunnerError";
        this.code = code;
    }
}

function delay(ms, signal) {
    if (signal?.aborted) {
        return Promise.reject(signal.reason || new OpenHandsRunnerError("OPENHANDS_ABORTED", "OpenHands execution was aborted."));
    }
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        function onAbort() {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            reject(signal.reason || new OpenHandsRunnerError("OPENHANDS_ABORTED", "OpenHands execution was aborted."));
        }
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

function normalizeUpstreamErrorCode(error) {
    const code = error?.code;
    return typeof code === "string" && /^[A-Z0-9_]{1,80}$/.test(code)
        ? code
        : "OPENHANDS_UPSTREAM_ERROR";
}

function createOpenHandsExecutionRunner({
    client,
    store,
    mapper,
    createHeartbeat = options => createTaskLeaseHeartbeat(options),
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    maxExecutionMs = DEFAULT_MAX_EXECUTION_MS,
    heartbeatIntervalMs = DEFAULT_INTERVAL_MS,
    now = () => Date.now(),
    sleep = delay
} = {}) {
    if (!client || typeof client.getServerInfo !== "function" || typeof client.startConversation !== "function" ||
        typeof client.getConversation !== "function" ||
        typeof client.getFinalResponse !== "function" ||
        typeof client.runConversation !== "function" ||
        typeof client.interruptConversation !== "function" ||
        typeof client.respondToConfirmation !== "function") {
        throw new TypeError("A complete OpenHands conversation client is required.");
    }
    if (!store || typeof store.reserve !== "function" ||
        typeof store.getForStep !== "function" || typeof store.transition !== "function") {
        throw new TypeError("A durable OpenHands execution store is required.");
    }
    if (!mapper || typeof mapper.mapTaskStep !== "function") {
        throw new TypeError("An OpenHands capability mapper is required.");
    }
    if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 250 || pollIntervalMs > MAX_POLL_INTERVAL_MS) {
        throw new RangeError("OpenHands poll interval must be between 250 and 30000 milliseconds.");
    }
    if (!Number.isInteger(maxExecutionMs) || maxExecutionMs < 1000 || maxExecutionMs > MAX_EXECUTION_MS) {
        throw new RangeError("OpenHands execution limit must be between 1000 and 1800000 milliseconds.");
    }

    async function run({ task, step, workerId, renewLease, isCancelled = async () => false } = {}) {
        if (!task || !step || typeof task.id !== "string" || typeof step.id !== "string" ||
            typeof workerId !== "string" || !workerId.trim() || typeof renewLease !== "function" ||
            typeof isCancelled !== "function") {
            throw new OpenHandsRunnerError("OPENHANDS_INVALID_INPUT", "Task, step, worker, lease renewal, and cancellation check are required.");
        }

        const payload = mapper.mapTaskStep({ task, step });
        const heartbeat = createHeartbeat({
            renewLease,
            intervalMs: heartbeatIntervalMs
        });
        let execution = null;
        let conversationId = null;
        const startedAt = now();

        async function assertOwned() {
            heartbeat.assertOwned();
        }

        async function transition(status, options = {}) {
            await assertOwned();
            const result = await store.transition({
                executionId: execution.id,
                workerId,
                status,
                ...(options.conversationId ? { conversationId: options.conversationId } : {}),
                ...(options.errorCode ? { errorCode: options.errorCode } : {}),
                ...(Object.hasOwn(options, "output") ? { output: options.output } : {})
            });
            await assertOwned();
            execution = result.execution;
            if (execution?.conversationId) conversationId = execution.conversationId;
            return result;
        }

        async function readConversation() {
            await assertOwned();
            const result = await client.getConversation(conversationId, { signal: heartbeat.signal });
            await assertOwned();
            const status = result?.data?.execution_status;
            if (typeof status !== "string" || !UPSTREAM_STATUSES.has(status)) {
                throw new OpenHandsRunnerError("OPENHANDS_INVALID_RESPONSE", "OpenHands returned an unsupported conversation execution status.");
            }
            return { status, data: result.data };
        }

        async function markUnknown(errorCode = "OPENHANDS_UPSTREAM_ERROR") {
            if (execution && !TERMINAL_STATUSES.has(execution.status)) {
                await transition("unknown", {
                    errorCode,
                    ...(conversationId && !execution.conversationId ? { conversationId } : {})
                });
            }
        }

        async function cancelCurrentExecution() {
            await assertOwned();
            const cancelled = await isCancelled();
            await assertOwned();
            if (!cancelled) return false;

            if (conversationId) {
                try {
                    await client.interruptConversation(conversationId, { signal: heartbeat.signal });
                    await assertOwned();
                } catch (error) {
                    await assertOwned();
                    await markUnknown(normalizeUpstreamErrorCode(error));
                    return { kind: "cancellation_pending", conversationId };
                }
            }
            if (!TERMINAL_STATUSES.has(execution.status)) {
                await transition("cancelled");
            }
            return { kind: "cancelled", conversationId };
        }

        async function resolveRemoteState(remote) {
            if (remote.status === "finished") {
                let final;
                try {
                    final = await client.getFinalResponse(conversationId, { signal: heartbeat.signal });
                    await assertOwned();
                } catch (error) {
                    await assertOwned();
                    await markUnknown(normalizeUpstreamErrorCode(error));
                    return { kind: "reconciliation_required", conversationId, errorCode: normalizeUpstreamErrorCode(error) };
                }
                const response = final?.data?.response;
                if (typeof response !== "string" || !response.trim() ||
                    Buffer.byteLength(response, "utf8") > MAX_FINAL_RESPONSE_BYTES) {
                    await transition("failed", { errorCode: "OPENHANDS_INVALID_FINAL_RESPONSE" });
                    return { kind: "failed", errorCode: "OPENHANDS_INVALID_FINAL_RESPONSE", conversationId };
                }
                const output = { response };
                await transition("completed", { output });
                return {
                    kind: "completed",
                    conversationId,
                    output
                };
            }

            if (remote.status === "error" || remote.status === "stuck") {
                await transition("failed", { errorCode: "OPENHANDS_AGENT_FAILED" });
                return { kind: "failed", errorCode: "OPENHANDS_AGENT_FAILED", conversationId };
            }

            if (remote.status === "waiting_for_confirmation") {
                if (step.approvalStatus !== "approved") {
                    if (execution.status !== "paused") {
                        await transition("paused", { errorCode: "OPENHANDS_CONFIRMATION_REQUIRED" });
                    }
                    return { kind: "awaiting_approval", conversationId, upstreamStatus: remote.status };
                }
                if (execution.lastErrorCode === "OPENHANDS_CONFIRMATION_SUBMITTED") {
                    return { kind: "reconciliation_required", conversationId, upstreamStatus: remote.status };
                }
                // Persist the confirmation intent before the remote request. If its
                // response is lost, a retry observes this marker and never submits
                // the same approval twice.
                if (execution.status === "running") {
                    await transition("paused", { errorCode: "OPENHANDS_CONFIRMATION_SUBMITTED" });
                } else {
                    await transition("running", { errorCode: "OPENHANDS_CONFIRMATION_SUBMITTED" });
                }
                if (execution.status === "paused") {
                    await transition("running", { errorCode: "OPENHANDS_CONFIRMATION_SUBMITTED" });
                }
                try {
                    await client.respondToConfirmation(
                        conversationId,
                        true,
                        "Approved through the task-step approval control",
                        { signal: heartbeat.signal }
                    );
                    await assertOwned();
                } catch (error) {
                    await assertOwned();
                    try {
                        remote = await readConversation();
                    } catch {
                        await assertOwned();
                        await markUnknown(normalizeUpstreamErrorCode(error));
                        return { kind: "reconciliation_required", conversationId, errorCode: normalizeUpstreamErrorCode(error) };
                    }
                    if (remote.status === "waiting_for_confirmation") {
                        return { kind: "reconciliation_required", conversationId, errorCode: normalizeUpstreamErrorCode(error) };
                    }
                }
                remote = await readConversation();
                if (remote.status === "running") {
                    if (execution.status !== "running") await transition("running");
                    return null;
                }
                if (remote.status === "finished") return resolveRemoteState(remote);
                return { kind: "reconciliation_required", conversationId, upstreamStatus: remote.status };
            }

            if (remote.status === "paused") {
                if (execution.lastErrorCode === "OPENHANDS_RUN_TIMEOUT" ||
                    step.approvalStatus === "approved") {
                    await client.runConversation(conversationId, { signal: heartbeat.signal });
                    await assertOwned();
                    if (execution.status !== "running") await transition("running");
                    return null;
                }
                if (execution.status !== "paused") await transition("paused");
                return { kind: "awaiting_approval", conversationId, upstreamStatus: remote.status };
            }

            if (remote.status === "deleting") {
                await markUnknown("OPENHANDS_CONVERSATION_DELETING");
                return { kind: "reconciliation_required", conversationId, upstreamStatus: remote.status };
            }

            return null;
        }

        try {
            await heartbeat.start();
            await assertOwned();

            const serverInfo = await client.getServerInfo({ signal: heartbeat.signal });
            await assertOwned();
            const availableRuntimes = serverInfo?.data?.available_conversation_runtimes;
            if (!Array.isArray(availableRuntimes) || !availableRuntimes.includes("docker")) {
                throw new OpenHandsRunnerError(
                    "OPENHANDS_DOCKER_RUNTIME_UNAVAILABLE",
                    "The Agent Server does not advertise the Docker conversation runtime."
                );
            }

            const existing = await store.getForStep(step.id);
            await assertOwned();
            if (existing) {
                execution = existing;
                // The no-op transition performs the same worker/lease fence as a write.
                await transition(execution.status, {
                    ...(execution.conversationId ? { conversationId: execution.conversationId } : {})
                });
            } else {
                const cancelledBeforeReserve = await isCancelled();
                await assertOwned();
                if (cancelledBeforeReserve) return { kind: "cancelled" };

                const reservation = await store.reserve({
                    stepId: step.id,
                    idempotencyKey: step.id,
                    workerId
                });
                await assertOwned();
                execution = reservation.execution;
            }

            conversationId = execution.conversationId || null;
            if (execution.status === "completed") {
                const cachedResponse = execution.output?.response;
                if (typeof cachedResponse === "string" && cachedResponse.trim() &&
                    Buffer.byteLength(cachedResponse, "utf8") <= MAX_FINAL_RESPONSE_BYTES) {
                    return {
                        kind: "completed",
                        conversationId,
                        alreadyTerminal: true,
                        output: { response: cachedResponse }
                    };
                }
                if (!conversationId) {
                    return {
                        kind: "reconciliation_required",
                        errorCode: "OPENHANDS_COMPLETED_OUTPUT_MISSING",
                        conversationId: null
                    };
                }
                try {
                    const final = await client.getFinalResponse(conversationId, { signal: heartbeat.signal });
                    await assertOwned();
                    const response = final?.data?.response;
                    if (typeof response !== "string" || !response.trim() ||
                        Buffer.byteLength(response, "utf8") > MAX_FINAL_RESPONSE_BYTES) {
                        return {
                            kind: "reconciliation_required",
                            errorCode: "OPENHANDS_COMPLETED_OUTPUT_MISSING",
                            conversationId
                        };
                    }
                    const output = { response };
                    await transition("completed", { output });
                    return { kind: "completed", conversationId, alreadyTerminal: true, output };
                } catch (error) {
                    await assertOwned();
                    return {
                        kind: "reconciliation_required",
                        errorCode: normalizeUpstreamErrorCode(error),
                        conversationId
                    };
                }
            }
            if (TERMINAL_STATUSES.has(execution.status)) {
                return { kind: execution.status, conversationId, alreadyTerminal: true };
            }

            const cancellationBeforeCreate = await cancelCurrentExecution();
            if (cancellationBeforeCreate) return cancellationBeforeCreate;

            if (!conversationId && execution.status === "reserved") {
                const createIntent = await transition("creating");
                if (!createIntent.changed) {
                    return { kind: "reconciliation_required", conversationId: null, status: "creating" };
                }
                try {
                    const created = await client.startConversation(payload, { signal: heartbeat.signal });
                    conversationId = created.data.id;
                    await assertOwned();
                    await transition("created", { conversationId });
                } catch (error) {
                    await assertOwned();
                    await markUnknown(normalizeUpstreamErrorCode(error));
                    return {
                        kind: "reconciliation_required",
                        errorCode: normalizeUpstreamErrorCode(error),
                        conversationId
                    };
                }
            } else if (!conversationId) {
                // A create request may have succeeded before its response was lost.
                // Without a server-issued ID, never create a second conversation.
                if (execution.status === "creating" || execution.status === "unknown") {
                    return { kind: "reconciliation_required", conversationId: null, status: execution.status };
                }
                throw new OpenHandsRunnerError("OPENHANDS_CONVERSATION_REQUIRED", "The persisted execution has no conversation ID.");
            }

            const currentCancellation = await cancelCurrentExecution();
            if (currentCancellation) return currentCancellation;

            let remote;
            try {
                remote = await readConversation();
            } catch (error) {
                await assertOwned();
                await markUnknown(normalizeUpstreamErrorCode(error));
                return { kind: "reconciliation_required", conversationId, errorCode: normalizeUpstreamErrorCode(error) };
            }

            if (execution.status === "created" ||
                (execution.status === "unknown" && remote.status === "idle")) {
                try {
                    await client.runConversation(conversationId, { signal: heartbeat.signal });
                    await assertOwned();
                    await transition("running");
                    remote = { status: "running", data: remote.data };
                } catch (error) {
                    await assertOwned();
                    try {
                        remote = await readConversation();
                    } catch {
                        await assertOwned();
                        await markUnknown(normalizeUpstreamErrorCode(error));
                        return { kind: "reconciliation_required", conversationId, errorCode: normalizeUpstreamErrorCode(error) };
                    }
                    if (remote.status === "idle") {
                        await markUnknown(normalizeUpstreamErrorCode(error));
                        return { kind: "reconciliation_required", conversationId, errorCode: normalizeUpstreamErrorCode(error) };
                    }
                    if (remote.status === "running" && execution.status !== "running") {
                        await transition("running");
                    }
                }
            } else if (remote.status === "running" && execution.status !== "running") {
                await transition("running");
            } else if (remote.status === "idle" && execution.status !== "running") {
                await markUnknown("OPENHANDS_UPSTREAM_IDLE");
                return { kind: "reconciliation_required", conversationId, upstreamStatus: remote.status };
            }

            const initialOutcome = await resolveRemoteState(remote);
            if (initialOutcome) return initialOutcome;

            while (now() - startedAt < maxExecutionMs) {
                await assertOwned();
                const cancellation = await cancelCurrentExecution();
                if (cancellation) return cancellation;

                await sleep(pollIntervalMs, heartbeat.signal);
                await assertOwned();

                try {
                    remote = await readConversation();
                } catch (error) {
                    await assertOwned();
                    await markUnknown(normalizeUpstreamErrorCode(error));
                    return { kind: "reconciliation_required", conversationId, errorCode: normalizeUpstreamErrorCode(error) };
                }

                const outcome = await resolveRemoteState(remote);
                if (outcome) return outcome;
                if (remote.status === "idle") {
                    // A running execution that becomes idle without a terminal
                    // response is ambiguous. Do not send a second run request.
                    await markUnknown("OPENHANDS_UPSTREAM_IDLE");
                    return { kind: "reconciliation_required", conversationId, upstreamStatus: remote.status };
                }
            }

            try {
                await client.interruptConversation(conversationId, { signal: heartbeat.signal });
                await assertOwned();
                await transition("paused", { errorCode: "OPENHANDS_RUN_TIMEOUT" });
                return { kind: "deferred", conversationId, errorCode: "OPENHANDS_RUN_TIMEOUT", upstreamStatus: "paused" };
            } catch (error) {
                await assertOwned();
                await markUnknown(normalizeUpstreamErrorCode(error));
                return { kind: "deferred", conversationId, errorCode: "OPENHANDS_RUN_TIMEOUT", reconciliationRequired: true };
            }
        } catch (error) {
            if (heartbeat.lost) {
                heartbeat.assertOwned();
            }
            throw error;
        } finally {
            await heartbeat.stop();
        }
    }

    return Object.freeze({ run });
}

module.exports = {
    OpenHandsRunnerError,
    createOpenHandsExecutionRunner,
    UPSTREAM_STATUSES,
    DEFAULT_POLL_INTERVAL_MS,
    DEFAULT_MAX_EXECUTION_MS,
    MAX_EXECUTION_MS,
    MAX_FINAL_RESPONSE_BYTES
};
