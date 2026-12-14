const RETRYABLE_NETWORK_CODES = new Set([
    "ECONNABORTED",
    "ECONNRESET",
    "ECONNREFUSED",
    "EAI_AGAIN",
    "ENOTFOUND",
    "ETIMEDOUT"
]);

function getHttpStatus(error) {
    const status = error?.status ?? error?.response?.status;
    if (status === undefined || status === null || status === "") return null;
    return Number.isInteger(Number(status)) ? Number(status) : null;
}

function getRetryAfterMs(errorOrHeaders, nowMs = Date.now()) {
    if (Number.isFinite(errorOrHeaders?.retryAfterMs) && errorOrHeaders.retryAfterMs >= 0) {
        return errorOrHeaders.retryAfterMs;
    }
    const headers = errorOrHeaders?.response?.headers || errorOrHeaders?.headers || errorOrHeaders;
    let value;

    if (typeof headers?.get === "function") {
        value = headers.get("retry-after") ?? headers.get("Retry-After");
    }
    value ??= headers?.["retry-after"] ?? headers?.["Retry-After"];
    if (Array.isArray(value)) value = value[0];
    if (value === undefined || value === null || String(value).trim() === "") return null;

    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);

    const dateMs = Date.parse(String(value));
    if (!Number.isFinite(dateMs)) return null;
    return Math.max(0, dateMs - nowMs);
}

function classifyExternalError(error) {
    if (["rate_limited", "transient", "permanent"].includes(error?.errorCategory)) {
        return {
            category: error.errorCategory,
            retryable: error.errorCategory !== "permanent",
            status: getHttpStatus(error)
        };
    }
    const status = getHttpStatus(error);
    if (status === 429) return { category: "rate_limited", retryable: true, status };
    if (status === 408 || status === 425 || (status !== null && status >= 500)) {
        return { category: "transient", retryable: true, status };
    }
    if (status !== null) return { category: "permanent", retryable: false, status };
    if (RETRYABLE_NETWORK_CODES.has(error?.code) || RETRYABLE_NETWORK_CODES.has(error?.cause?.code)) {
        return { category: "transient", retryable: true, status: null };
    }
    if (error instanceof TypeError) return { category: "permanent", retryable: false, status: null };
    return { category: "transient", retryable: true, status: null };
}

function calculateRetryDelay({
    attempt = 1,
    retryAfterMs = null,
    baseDelayMs = 1000,
    maxDelayMs = 300000,
    random = Math.random
} = {}) {
    const safeAttempt = Number.isInteger(attempt) && attempt > 0 ? attempt : 1;
    const safeBase = Number.isFinite(baseDelayMs) && baseDelayMs >= 0 ? baseDelayMs : 1000;
    const safeMax = Number.isFinite(maxDelayMs) && maxDelayMs >= 0 ? maxDelayMs : 300000;
    const exponential = Math.min(safeMax, safeBase * (2 ** Math.min(safeAttempt - 1, 30)));
    const serverDelay = Number.isFinite(retryAfterMs) && retryAfterMs >= 0
        ? Math.min(retryAfterMs, safeMax)
        : 0;
    const rawDelay = Math.min(safeMax, Math.max(exponential, serverDelay));
    const jitter = 0.8 + (Math.min(Math.max(Number(random()) || 0, 0), 1) * 0.4);
    const jitteredDelay = Math.round(rawDelay * jitter);

    // Jitter may extend the wait, but never schedule earlier than Retry-After.
    return Math.min(safeMax, Math.max(serverDelay, jitteredDelay));
}

function toExternalServiceError(error, service) {
    const classification = classifyExternalError(error);
    const statusText = classification.status ? `HTTP ${classification.status}` : "network error";
    const wrapped = new Error(`${service} request failed: ${statusText}`, { cause: error });
    wrapped.name = "ExternalServiceError";
    wrapped.service = service;
    wrapped.status = classification.status;
    wrapped.code = error?.code ?? null;
    wrapped.errorCategory = classification.category;
    wrapped.retryable = classification.retryable;
    wrapped.retryAfterMs = getRetryAfterMs(error);
    wrapped.rateLimitDelayMs = error?.rateLimitDelayMs ?? null;
    return wrapped;
}

module.exports = {
    RETRYABLE_NETWORK_CODES,
    getHttpStatus,
    getRetryAfterMs,
    classifyExternalError,
    calculateRetryDelay,
    toExternalServiceError
};
