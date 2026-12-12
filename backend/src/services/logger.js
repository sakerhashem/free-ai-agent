
const LOG_LEVELS = {
    debug: 10,
    info: 20,
    warn: 30,
    error: 40
};

const SENSITIVE_KEY_PATTERN =
    /api.?key|authorization|password|secret|token|credential/i;

function sanitizeString(value) {
    return value
        .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
        .replace(/\bAIza[\w-]{20,}\b/g, "[REDACTED]");
}

function sanitize(value) {
    if (value instanceof Error) {
        return {
            name: value.name,
            message: sanitizeString(value.message),
            code: value.code ?? null,
            status: value.status ?? value.response?.status ?? null,
            provider: value.provider ?? null
        };
    }

    if (typeof value === "string") {
        return sanitizeString(value);
    }

    if (Array.isArray(value)) {
        return value.map(sanitize);
    }

    if (value && typeof value === "object") {
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [
                key,
                SENSITIVE_KEY_PATTERN.test(key)
                    ? "[REDACTED]"
                    : sanitize(item)
            ])
        );
    }

    return value;
}

function createLogger({
    level = process.env.LOG_LEVEL || "info",
    sink = console
} = {}) {
    const configuredLevel = LOG_LEVELS[level] ?? LOG_LEVELS.info;

    function write(logLevel, message, metadata = {}) {
        if (LOG_LEVELS[logLevel] < configuredLevel) {
            return;
        }

        const entry = {
            timestamp: new Date().toISOString(),
            level: logLevel,
            message: sanitize(String(message)),
            ...sanitize(metadata)
        };

        const output = JSON.stringify(entry);

        sink[logLevel](output);
    }

    return {
        debug: (message, metadata) => write("debug", message, metadata),
        info: (message, metadata) => write("info", message, metadata),
        warn: (message, metadata) => write("warn", message, metadata),
        error: (message, metadata) => write("error", message, metadata)
    };
}

const logger = createLogger();

module.exports = {
    logger,
    createLogger,
    sanitize
};
