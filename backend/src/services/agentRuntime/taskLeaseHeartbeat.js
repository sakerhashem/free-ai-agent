class TaskLeaseHeartbeatError extends Error {
    constructor(message = "The task lease is no longer owned by this worker.", cause) {
        super(message, cause ? { cause } : undefined);
        this.name = "TaskLeaseHeartbeatError";
        this.code = "TASK_LEASE_LOST";
    }
}

const DEFAULT_INTERVAL_MS = 20000;
const MIN_INTERVAL_MS = 1000;
const MAX_INTERVAL_MS = 30000;

function createTaskLeaseHeartbeat({
    renewLease,
    intervalMs = DEFAULT_INTERVAL_MS,
    onLeaseLost = () => {},
    setTimeoutImpl = setTimeout,
    clearTimeoutImpl = clearTimeout
} = {}) {
    if (typeof renewLease !== "function") {
        throw new TypeError("A task lease renewal function is required.");
    }
    if (!Number.isInteger(intervalMs) || intervalMs < MIN_INTERVAL_MS || intervalMs > MAX_INTERVAL_MS) {
        throw new RangeError("Task lease heartbeat interval must be between 1000 and 30000 milliseconds.");
    }
    if (typeof setTimeoutImpl !== "function" || typeof clearTimeoutImpl !== "function") {
        throw new TypeError("Task lease heartbeat requires timeout scheduling functions.");
    }

    const controller = new AbortController();
    let timer = null;
    let inFlight = null;
    let started = false;
    let stopped = false;
    let failure = null;

    function assertOwned() {
        if (failure) throw failure;
        if (!started || stopped) {
            throw new TaskLeaseHeartbeatError("Task lease heartbeat is not active.");
        }
    }

    function loseLease(error) {
        // A renewal already in flight when stop() begins must still be able
        // to report a lost lease; otherwise a result could escape the fence.
        if (failure || (stopped && !inFlight)) return;
        failure = error instanceof TaskLeaseHeartbeatError
            ? error
            : new TaskLeaseHeartbeatError(undefined, error);
        controller.abort(failure);
        try {
            onLeaseLost(failure);
        } catch {
            // Observability callbacks must not hide the lease-loss condition.
        }
    }

    async function renew() {
        if (stopped || failure) return;
        inFlight = Promise.resolve().then(() => renewLease());
        try {
            const result = await inFlight;
            if (result !== true && result?.owned !== true) {
                throw new TaskLeaseHeartbeatError();
            }
        } catch (error) {
            loseLease(error);
            throw failure;
        } finally {
            inFlight = null;
        }
    }

    function scheduleNext() {
        if (stopped || failure) return;
        timer = setTimeoutImpl(async () => {
            timer = null;
            try {
                await renew();
                scheduleNext();
            } catch {
                // The abort signal and assertOwned() expose the terminal state.
            }
        }, intervalMs);
        timer?.unref?.();
    }

    async function start() {
        if (started) {
            assertOwned();
            return api;
        }
        if (stopped) throw new TaskLeaseHeartbeatError("Task lease heartbeat has already stopped.");
        started = true;
        await renew();
        assertOwned();
        scheduleNext();
        return api;
    }

    async function stop() {
        if (stopped) {
            if (failure) throw failure;
            return;
        }
        stopped = true;
        if (timer !== null) {
            clearTimeoutImpl(timer);
            timer = null;
        }
        if (inFlight) {
            try {
                await inFlight;
            } catch {
                // The failure is rethrown below after the renewal settles.
            }
        }
        if (failure) throw failure;
    }

    const api = Object.freeze({
        start,
        stop,
        assertOwned,
        get signal() {
            return controller.signal;
        },
        get lost() {
            return failure !== null;
        }
    });
    return api;
}

module.exports = {
    TaskLeaseHeartbeatError,
    createTaskLeaseHeartbeat,
    DEFAULT_INTERVAL_MS,
    MIN_INTERVAL_MS,
    MAX_INTERVAL_MS
};
