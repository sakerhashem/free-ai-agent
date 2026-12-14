const { calculateRetryDelay, getHttpStatus, getRetryAfterMs } = require("./retryPolicy");

function createServiceRequestGate({
    now = () => Date.now(),
    sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
    random = Math.random,
    baseDelayMs = 5000,
    maxDelayMs = 300000
} = {}) {
    let queue = Promise.resolve();
    let blockedUntil = 0;

    function run(operation) {
        const request = queue.then(async () => {
            const delay = Math.max(0, blockedUntil - now());
            if (delay > 0) await sleep(delay);

            try {
                return await operation();
            } catch (error) {
                if (getHttpStatus(error) === 429) {
                    const retryAfterMs = getRetryAfterMs(error, now());
                    const cooldownMs = calculateRetryDelay({
                        attempt: 1,
                        retryAfterMs,
                        baseDelayMs,
                        maxDelayMs,
                        random
                    });
                    blockedUntil = Math.max(blockedUntil, now() + cooldownMs);
                    try {
                        error.retryAfterMs = retryAfterMs;
                        error.rateLimitDelayMs = cooldownMs;
                    } catch {
                        // The caller still receives the original service error.
                    }
                }
                throw error;
            }
        });

        queue = request.then(() => undefined, () => undefined);
        return request;
    }

    return {
        run,
        getBlockedUntil: () => blockedUntil
    };
}

module.exports = createServiceRequestGate;
module.exports.createServiceRequestGate = createServiceRequestGate;
