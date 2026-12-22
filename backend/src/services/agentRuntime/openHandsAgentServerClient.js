const DEFAULT_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 30000;
const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;

class OpenHandsClientError extends Error {
    constructor(message, { code = "OPENHANDS_CLIENT_ERROR", status = null, cause } = {}) {
        super(message, cause ? { cause } : undefined);
        this.name = "OpenHandsClientError";
        this.code = code;
        this.status = status;
    }
}

function isLoopbackHostname(hostname) {
    const host = String(hostname || "").toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

function validateBaseUrl(value) {
    let url;
    try {
        url = new URL(value);
    } catch (error) {
        throw new OpenHandsClientError("OpenHands Agent Server URL is invalid.", {
            code: "OPENHANDS_CONFIG_INVALID",
            cause: error
        });
    }

    const localHttp = url.protocol === "http:" && isLoopbackHostname(url.hostname);
    if (url.protocol !== "https:" && !localHttp) {
        throw new OpenHandsClientError("OpenHands Agent Server must use HTTPS; HTTP is allowed only for loopback development.", {
            code: "OPENHANDS_CONFIG_INVALID"
        });
    }
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
        throw new OpenHandsClientError("OpenHands Agent Server URL must contain only an origin, without credentials, path, query, or fragment.", {
            code: "OPENHANDS_CONFIG_INVALID"
        });
    }
    return url;
}

function readOpenHandsConfig(env = process.env) {
    const baseUrl = env.OPENHANDS_AGENT_SERVER_URL;
    const apiKey = env.OPENHANDS_AGENT_SERVER_API_KEY;
    if (!baseUrl || typeof baseUrl !== "string") {
        throw new OpenHandsClientError("OPENHANDS_AGENT_SERVER_URL is not configured.", {
            code: "OPENHANDS_CONFIG_MISSING"
        });
    }
    validateBaseUrl(baseUrl);
    if (typeof apiKey !== "string" || apiKey.trim().length < 32) {
        throw new OpenHandsClientError("OPENHANDS_AGENT_SERVER_API_KEY must contain at least 32 characters.", {
            code: "OPENHANDS_CONFIG_MISSING"
        });
    }

    const timeoutMs = Number(env.OPENHANDS_AGENT_SERVER_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_TIMEOUT_MS) {
        throw new OpenHandsClientError("OpenHands request timeout must be between 1000 and 30000 milliseconds.", {
            code: "OPENHANDS_CONFIG_INVALID"
        });
    }
    return { baseUrl: baseUrl.replace(/\/$/, ""), apiKey: apiKey.trim(), timeoutMs };
}

async function readBoundedBody(response, maxBytes) {
    if (!response.body?.getReader) {
        const text = await response.text();
        if (Buffer.byteLength(text, "utf8") > maxBytes) {
            throw new OpenHandsClientError("OpenHands response exceeded the configured size limit.", {
                code: "OPENHANDS_RESPONSE_TOO_LARGE"
            });
        }
        return text;
    }

    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            totalBytes += value.byteLength;
            if (totalBytes > maxBytes) {
                await reader.cancel();
                throw new OpenHandsClientError("OpenHands response exceeded the configured size limit.", {
                    code: "OPENHANDS_RESPONSE_TOO_LARGE"
                });
            }
            chunks.push(Buffer.from(value));
        }
    } finally {
        reader.releaseLock?.();
    }
    return Buffer.concat(chunks).toString("utf8");
}

function createOpenHandsAgentServerClient({
    baseUrl,
    apiKey,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
    fetchImpl = globalThis.fetch
} = {}) {
    const origin = validateBaseUrl(baseUrl).origin;
    if (typeof apiKey !== "string" || apiKey.trim().length < 32) {
        throw new OpenHandsClientError("OpenHands API key must contain at least 32 characters.", {
            code: "OPENHANDS_CONFIG_MISSING"
        });
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_TIMEOUT_MS) {
        throw new OpenHandsClientError("OpenHands request timeout must be between 1000 and 30000 milliseconds.", {
            code: "OPENHANDS_CONFIG_INVALID"
        });
    }
    if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1024 || maxResponseBytes > MAX_RESPONSE_BYTES) {
        throw new OpenHandsClientError("OpenHands response limit must be between 1024 and 1048576 bytes.", {
            code: "OPENHANDS_CONFIG_INVALID"
        });
    }
    if (typeof fetchImpl !== "function") {
        throw new OpenHandsClientError("A Fetch-compatible HTTP transport is required.", {
            code: "OPENHANDS_CONFIG_INVALID"
        });
    }

    async function request(path) {
        const url = new URL(path, origin);
        if (url.origin !== origin || !["/health", "/ready", "/server_info"].includes(url.pathname) || url.search || url.hash) {
            throw new OpenHandsClientError("OpenHands endpoint is not in the read-only health allowlist.", {
                code: "OPENHANDS_ENDPOINT_NOT_ALLOWED"
            });
        }

        let response;
        try {
            response = await fetchImpl(url.toString(), {
                method: "GET",
                headers: {
                    Accept: "application/json",
                    "X-Session-API-Key": apiKey
                },
                signal: AbortSignal.timeout(timeoutMs),
                redirect: "error"
            });
        } catch (error) {
            const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
            throw new OpenHandsClientError(
                timedOut ? "OpenHands Agent Server request timed out." : "OpenHands Agent Server is unreachable.",
                { code: timedOut ? "OPENHANDS_TIMEOUT" : "OPENHANDS_UNAVAILABLE", cause: error }
            );
        }

        if (!response.ok) {
            throw new OpenHandsClientError(
                response.status === 401 || response.status === 403
                    ? "OpenHands Agent Server rejected authentication."
                    : `OpenHands Agent Server returned HTTP ${response.status}.`,
                { code: response.status === 401 || response.status === 403 ? "OPENHANDS_UNAUTHORIZED" : "OPENHANDS_HTTP_ERROR", status: response.status }
            );
        }

        const text = await readBoundedBody(response, maxResponseBytes);
        if (!text.trim()) return { status: response.status, data: null };
        try {
            return { status: response.status, data: JSON.parse(text) };
        } catch (error) {
            throw new OpenHandsClientError("OpenHands Agent Server returned invalid JSON.", {
                code: "OPENHANDS_INVALID_RESPONSE",
                cause: error
            });
        }
    }

    return Object.freeze({
        healthCheck: () => request("/health"),
        readinessCheck: () => request("/ready"),
        getServerInfo: () => request("/server_info")
    });
}

function createOpenHandsAgentServerClientFromEnv(options = {}) {
    const config = readOpenHandsConfig(options.env || process.env);
    return createOpenHandsAgentServerClient({ ...config, ...options });
}

module.exports = {
    OpenHandsClientError,
    readOpenHandsConfig,
    createOpenHandsAgentServerClient,
    createOpenHandsAgentServerClientFromEnv
};
