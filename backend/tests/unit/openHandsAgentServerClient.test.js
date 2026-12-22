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
    await assert.rejects(
        () => client.request?.("/api/conversations"),
        error => error.code === "OPENHANDS_ENDPOINT_NOT_ALLOWED"
    );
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
