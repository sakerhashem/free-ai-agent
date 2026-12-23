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

    async function request(path, { method = "GET", body, signal } = {}) {
        const url = new URL(path, origin);
        const allowedPath = [
            "/health",
            "/ready",
            "/server_info",
            /^\/api\/conversations$/,
            /^\/api\/conversations\/[0-9a-f-]{36}$/,
            /^\/api\/conversations\/[0-9a-f-]{36}\/(agent_final_response|run|interrupt|pause|events\/respond_to_confirmation)$/
        ].some(rule => typeof rule === "string" ? rule === url.pathname : rule.test(url.pathname));
        if (url.origin !== origin || !allowedPath || url.search || url.hash || !["GET", "POST"].includes(method)) {
            throw new OpenHandsClientError("OpenHands endpoint is not in the conversation lifecycle allowlist.", {
                code: "OPENHANDS_ENDPOINT_NOT_ALLOWED"
            });
        }

        let response;
        try {
            response = await fetchImpl(url.toString(), {
                method,
                headers: {
                    Accept: "application/json",
                    "X-Session-API-Key": apiKey,
                    ...(body === undefined ? {} : { "Content-Type": "application/json" })
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                signal: signal && typeof AbortSignal.any === "function"
                    ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal])
                    : AbortSignal.timeout(timeoutMs),
                redirect: "error"
            });
        } catch (error) {
            const aborted = signal?.aborted === true;
            const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
            throw new OpenHandsClientError(
                aborted
                    ? "OpenHands Agent Server request was aborted."
                    : timedOut
                        ? "OpenHands Agent Server request timed out."
                        : "OpenHands Agent Server is unreachable.",
                { code: aborted ? "OPENHANDS_ABORTED" : timedOut ? "OPENHANDS_TIMEOUT" : "OPENHANDS_UNAVAILABLE", cause: error }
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

    function validateConversationId(conversationId) {
        if (typeof conversationId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(conversationId)) {
            throw new OpenHandsClientError("OpenHands conversation ID must be a UUID.", {
                code: "OPENHANDS_INVALID_INPUT"
            });
        }
        return conversationId;
    }

    function validateStartConversationPayload(payload) {
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
            throw new OpenHandsClientError("OpenHands conversation payload must be an object.", {
                code: "OPENHANDS_INVALID_INPUT"
            });
        }
        const workingDir = payload.workspace?.working_dir;
        if (typeof workingDir !== "string" || !workingDir.startsWith("/workspace/") && workingDir !== "/workspace" ||
            workingDir.includes("\\\\") || workingDir.split("/").includes("..")) {
            throw new OpenHandsClientError("OpenHands workspace must be inside the isolated /workspace mount.", {
                code: "OPENHANDS_INVALID_INPUT"
            });
        }
        const agentSources = ["agent", "agent_settings", "agent_profile_id"]
            .filter(key => payload[key] !== undefined && payload[key] !== null);
        if (agentSources.length !== 1) {
            throw new OpenHandsClientError("OpenHands conversation payload must specify exactly one agent source.", {
                code: "OPENHANDS_INVALID_INPUT"
            });
        }
        let serialized;
        try {
            serialized = JSON.stringify(payload);
        } catch (error) {
            throw new OpenHandsClientError("OpenHands conversation payload is not serializable.", {
                code: "OPENHANDS_INVALID_INPUT",
                cause: error
            });
        }
        if (Buffer.byteLength(serialized, "utf8") > 64 * 1024) {
            throw new OpenHandsClientError("OpenHands conversation payload exceeds the 64 KB limit.", {
                code: "OPENHANDS_INVALID_INPUT"
            });
        }
        return payload;
    }

    return Object.freeze({
        healthCheck: () => request("/health"),
        readinessCheck: () => request("/ready"),
        getServerInfo: (options = {}) => request("/server_info", { signal: options.signal }),
        startConversation: async (payload, options = {}) => {
            const result = await request("/api/conversations", {
                method: "POST",
                body: validateStartConversationPayload(payload),
                signal: options.signal
            });
            if (!result.data || typeof result.data.id !== "string" ||
                !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(result.data.id)) {
                throw new OpenHandsClientError("OpenHands did not return a valid conversation ID.", {
                    code: "OPENHANDS_INVALID_RESPONSE"
                });
            }
            return result;
        },
        getConversation: (conversationId, options = {}) =>
            request(`/api/conversations/${validateConversationId(conversationId)}`, { signal: options.signal }),
        getFinalResponse: (conversationId, options = {}) =>
            request(`/api/conversations/${validateConversationId(conversationId)}/agent_final_response`, { signal: options.signal }),
        runConversation: (conversationId, options = {}) =>
            request(`/api/conversations/${validateConversationId(conversationId)}/run`, { method: "POST", signal: options.signal }),
        interruptConversation: (conversationId, options = {}) =>
            request(`/api/conversations/${validateConversationId(conversationId)}/interrupt`, { method: "POST", signal: options.signal }),
        pauseConversation: (conversationId, options = {}) =>
            request(`/api/conversations/${validateConversationId(conversationId)}/pause`, { method: "POST", signal: options.signal }),
        respondToConfirmation: (conversationId, accept, reason = "Task-step approval", options = {}) => {
            if (typeof accept !== "boolean" || typeof reason !== "string" || !reason.trim() || reason.length > 240) {
                throw new OpenHandsClientError("Confirmation response must include a decision and a bounded reason.", {
                    code: "OPENHANDS_INVALID_INPUT"
                });
            }
            return request(
                `/api/conversations/${validateConversationId(conversationId)}/events/respond_to_confirmation`,
                { method: "POST", body: { accept, reason: reason.trim() }, signal: options.signal }
            );
        }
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
