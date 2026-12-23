const test = require("node:test");
const assert = require("node:assert/strict");
const {
    OpenHandsClientError,
    readOpenHandsConfig,
    createOpenHandsAgentServerClient,
    createOpenHandsAgentServerClientFromEnv
} = require("../../src/services/agentRuntime/openHandsAgentServerClient");

const API_KEY = "a".repeat(64);

function response(status, body = { ok: true }) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" }
    });
}

test("OpenHands configuration requires an HTTPS origin and a strong session key", () => {
    assert.throws(() => readOpenHandsConfig({}), error =>
        error instanceof OpenHandsClientError && error.code === "OPENHANDS_CONFIG_MISSING");
    assert.throws(() => readOpenHandsConfig({
        OPENHANDS_AGENT_SERVER_URL: "http://agent.example.com",
        OPENHANDS_AGENT_SERVER_API_KEY: API_KEY
    }), error => error.code === "OPENHANDS_CONFIG_INVALID");
    assert.throws(() => readOpenHandsConfig({
        OPENHANDS_AGENT_SERVER_URL: "https://agent.example.com",
        OPENHANDS_AGENT_SERVER_API_KEY: "short"
    }), error => error.code === "OPENHANDS_CONFIG_MISSING");
    assert.deepEqual(readOpenHandsConfig({
        OPENHANDS_AGENT_SERVER_URL: "http://127.0.0.1:8000",
        OPENHANDS_AGENT_SERVER_API_KEY: API_KEY
    }), {
        baseUrl: "http://127.0.0.1:8000",
        apiKey: API_KEY,
        timeoutMs: 5000
    });
});

test("OpenHands client sends the session key and restricts calls to health endpoints", async () => {
    const calls = [];
    const client = createOpenHandsAgentServerClient({
        baseUrl: "http://localhost:8000",
        apiKey: API_KEY,
        fetchImpl: async (url, options) => {
            calls.push({ url, options });
            return response(200, { status: "ok" });
        }
    });

    assert.deepEqual(await client.healthCheck(), {
        status: 200,
        data: { status: "ok" }
    });
    assert.equal(calls[0].url, "http://localhost:8000/health");
    assert.equal(calls[0].options.method, "GET");
    assert.equal(calls[0].options.headers["X-Session-API-Key"], API_KEY);
    assert.equal(calls[0].options.redirect, "error");
    assert.equal(typeof calls[0].options.signal, "object");
    assert.equal(typeof client.startExecution, "undefined");
});

test("OpenHands client exposes readiness and server information without arbitrary URL access", async () => {
    const urls = [];
    const client = createOpenHandsAgentServerClient({
        baseUrl: "https://agent.example.com",
        apiKey: API_KEY,
        fetchImpl: async url => {
            urls.push(url);
            return response(200);
        }
    });
    await client.readinessCheck();
    await client.getServerInfo();
    assert.deepEqual(urls, [
        "https://agent.example.com/ready",
        "https://agent.example.com/server_info"
    ]);
});

test("OpenHands authentication failures are mapped without leaking credentials", async () => {
    const client = createOpenHandsAgentServerClient({
        baseUrl: "https://agent.example.com",
        apiKey: API_KEY,
        fetchImpl: async () => response(401, { detail: "private server detail" })
    });
    await assert.rejects(client.healthCheck(), error => {
        assert.equal(error.code, "OPENHANDS_UNAUTHORIZED");
        assert.match(error.message, /rejected authentication/);
        assert.equal(error.message.includes(API_KEY), false);
        assert.equal(error.message.includes("private server detail"), false);
        return true;
    });
});

test("OpenHands client maps network errors and timeouts", async () => {
    const unavailable = createOpenHandsAgentServerClient({
        baseUrl: "https://agent.example.com",
        apiKey: API_KEY,
        fetchImpl: async () => { throw new Error("socket detail"); }
    });
    await assert.rejects(unavailable.healthCheck(), error =>
        error.code === "OPENHANDS_UNAVAILABLE" && !error.message.includes("socket detail"));

    const timeout = createOpenHandsAgentServerClient({
        baseUrl: "https://agent.example.com",
        apiKey: API_KEY,
        fetchImpl: async () => {
            const error = new Error("timed out");
            error.name = "TimeoutError";
            throw error;
        }
    });
    await assert.rejects(timeout.healthCheck(), error => error.code === "OPENHANDS_TIMEOUT");
});

test("OpenHands client enforces response size and JSON contracts", async () => {
    const oversized = createOpenHandsAgentServerClient({
        baseUrl: "https://agent.example.com",
        apiKey: API_KEY,
        maxResponseBytes: 1024,
        fetchImpl: async () => new Response("x".repeat(2048), { status: 200 })
    });
    await assert.rejects(oversized.healthCheck(), error => error.code === "OPENHANDS_RESPONSE_TOO_LARGE");

    const invalidJson = createOpenHandsAgentServerClient({
        baseUrl: "https://agent.example.com",
        apiKey: API_KEY,
        fetchImpl: async () => new Response("not-json", { status: 200 })
    });
    await assert.rejects(invalidJson.healthCheck(), error => error.code === "OPENHANDS_INVALID_RESPONSE");
});

test("OpenHands client rejects redirects and invalid timeout or response limits", async () => {
    assert.throws(() => createOpenHandsAgentServerClient({
        baseUrl: "https://agent.example.com",
        apiKey: API_KEY,
        timeoutMs: 100
    }), error => error.code === "OPENHANDS_CONFIG_INVALID");
    assert.throws(() => createOpenHandsAgentServerClient({
        baseUrl: "https://agent.example.com",
        apiKey: API_KEY,
        maxResponseBytes: 10
    }), error => error.code === "OPENHANDS_CONFIG_INVALID");
    assert.throws(() => createOpenHandsAgentServerClient({
        baseUrl: "https://user:pass@agent.example.com",
        apiKey: API_KEY
    }), error => error.code === "OPENHANDS_CONFIG_INVALID");
});

test("OpenHands lifecycle methods use only the pinned conversation routes", async () => {
    const calls = [];
    const conversationId = "123e4567-e89b-42d3-a456-426614174000";
    const client = createOpenHandsAgentServerClient({
        baseUrl: "http://localhost:8000",
        apiKey: API_KEY,
        fetchImpl: async (url, options) => {
            calls.push({ url, options });
            if (url.endsWith("/api/conversations")) {
                return response(201, { id: conversationId });
            }
            if (url.endsWith("/agent_final_response")) {
                return response(200, { response: "completed" });
            }
            return response(200, { ok: true });
        }
    });

    const payload = {
        workspace: { working_dir: "/workspace/project" },
        agent_settings: { agent_kind: "Agent" },
        initial_message: { role: "user", content: [{ type: "text", text: "Inspect this project." }] }
    };
    assert.equal((await client.startConversation(payload)).data.id, conversationId);
    await client.getConversation(conversationId);
    assert.deepEqual((await client.getFinalResponse(conversationId)).data, { response: "completed" });
    await client.runConversation(conversationId);
    await client.interruptConversation(conversationId);
    await client.pauseConversation(conversationId);
    await client.respondToConfirmation(conversationId, true, "Task step approved");

    assert.deepEqual(calls.map(call => [new URL(call.url).pathname, call.options.method]), [
        ["/api/conversations", "POST"],
        [`/api/conversations/${conversationId}`, "GET"],
        [`/api/conversations/${conversationId}/agent_final_response`, "GET"],
        [`/api/conversations/${conversationId}/run`, "POST"],
        [`/api/conversations/${conversationId}/interrupt`, "POST"],
        [`/api/conversations/${conversationId}/pause`, "POST"],
        [`/api/conversations/${conversationId}/events/respond_to_confirmation`, "POST"]
    ]);
    assert.equal(calls[0].options.headers["X-Session-API-Key"], API_KEY);
    assert.deepEqual(JSON.parse(calls[0].options.body), payload);
    assert.equal(calls[3].options.body, undefined);
    assert.deepEqual(JSON.parse(calls[6].options.body), {
        accept: true,
        reason: "Task step approved"
    });
    assert.throws(() => client.respondToConfirmation(conversationId, "yes"), error =>
        error.code === "OPENHANDS_INVALID_INPUT");
});

test("OpenHands lifecycle methods reject unsafe workspaces, ambiguous agent sources, and invalid IDs", async () => {
    let calls = 0;
    const client = createOpenHandsAgentServerClient({
        baseUrl: "https://agent.example.com",
        apiKey: API_KEY,
        fetchImpl: async () => {
            calls += 1;
            return response(200, { id: "123e4567-e89b-42d3-a456-426614174000" });
        }
    });

    await assert.rejects(client.startConversation({
        workspace: { working_dir: "/etc" },
        agent_settings: {}
    }), error => error.code === "OPENHANDS_INVALID_INPUT");
    await assert.rejects(client.startConversation({
        workspace: { working_dir: "/workspace/../etc" },
        agent_settings: {}
    }), error => error.code === "OPENHANDS_INVALID_INPUT");
    await assert.rejects(client.startConversation({
        workspace: { working_dir: "/workspace/project" },
        agent_settings: {},
        agent: {}
    }), error => error.code === "OPENHANDS_INVALID_INPUT");
    assert.throws(() => client.getConversation("../other"), error =>
        error.code === "OPENHANDS_INVALID_INPUT");
    assert.throws(() => client.runConversation("not-a-uuid"), error =>
        error.code === "OPENHANDS_INVALID_INPUT");
    assert.equal(calls, 0);
});

test("OpenHands create response must contain a valid conversation UUID", async () => {
    const client = createOpenHandsAgentServerClient({
        baseUrl: "https://agent.example.com",
        apiKey: API_KEY,
        fetchImpl: async () => response(201, { id: "not-a-uuid" })
    });
    await assert.rejects(client.startConversation({
        workspace: { working_dir: "/workspace/project" },
        agent_settings: {}
    }), error => error.code === "OPENHANDS_INVALID_RESPONSE");
});

test("OpenHands client can be created from environment configuration", async () => {
    const client = createOpenHandsAgentServerClientFromEnv({
        env: {
            OPENHANDS_AGENT_SERVER_URL: "https://agent.example.com",
            OPENHANDS_AGENT_SERVER_API_KEY: API_KEY
        },
        fetchImpl: async () => response(200)
    });
    assert.equal((await client.healthCheck()).status, 200);
});


test("OpenHands lifecycle requests accept an AbortSignal and report caller cancellation", async () => {
    const conversationId = "123e4567-e89b-42d3-a456-426614174000";
    const controller = new AbortController();
    let capturedSignal;
    const client = createOpenHandsAgentServerClient({
        baseUrl: "https://agent.example.com",
        apiKey: API_KEY,
        fetchImpl: async (_url, options) => {
            capturedSignal = options.signal;
            return new Promise((_resolve, reject) => {
                options.signal.addEventListener("abort", () => {
                    reject(new DOMException("Aborted", "AbortError"));
                }, { once: true });
            });
        }
    });

    const pending = client.getConversation(conversationId, { signal: controller.signal });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof capturedSignal?.addEventListener, "function");
    controller.abort(new Error("worker lost task lease"));
    await assert.rejects(pending, error =>
        error.code === "OPENHANDS_ABORTED" && !error.message.includes("worker lost task lease"));
});
