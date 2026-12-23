const test = require("node:test");
const assert = require("node:assert/strict");
const {
    ENABLE_FLAG,
    APPROVAL_FLAG,
    getOpenHandsRuntimeGate,
    createOpenHandsRuntime
} = require("../../src/services/agentRuntime/openHandsRuntimeFactory");

const configuredEnv = () => ({
    [ENABLE_FLAG]: "true",
    [APPROVAL_FLAG]: "true",
    OPENHANDS_AGENT_SERVER_URL: "https://agent.example",
    OPENHANDS_AGENT_SERVER_API_KEY: "x".repeat(48),
    OPENHANDS_AGENT_PROFILE_ID: "123e4567-e89b-42d3-a456-426614174002"
});

test("OpenHands runtime composition stays inert when both gates are not explicitly enabled", () => {
    for (const env of [
        {},
        { ...configuredEnv(), [ENABLE_FLAG]: "false" },
        { ...configuredEnv(), [APPROVAL_FLAG]: "false" }
    ]) {
        let constructed = false;
        const runtime = createOpenHandsRuntime({
            env,
            createClient: () => { constructed = true; },
            createStore: () => { constructed = true; },
            createMapper: () => { constructed = true; },
            createRunner: () => { constructed = true; }
        });
        assert.equal(runtime.composed, false);
        assert.equal(runtime.runner, null);
        assert.equal(runtime.status.executionAllowed, false);
        assert.equal(constructed, false);
    }
});

test("OpenHands gate requires both independent explicit flags", () => {
    assert.deepEqual(getOpenHandsRuntimeGate({}), {
        featureFlagRequested: false,
        explicitApproval: false,
        allowed: false
    });
    assert.equal(getOpenHandsRuntimeGate({ [ENABLE_FLAG]: "true" }).allowed, false);
    assert.equal(getOpenHandsRuntimeGate({ [APPROVAL_FLAG]: "true" }).allowed, false);
    assert.equal(getOpenHandsRuntimeGate({
        [ENABLE_FLAG]: "true",
        [APPROVAL_FLAG]: "true"
    }).allowed, true);
});

test("OpenHands runtime composition wires client, store, mapper and runner only after both gates", () => {
    const calls = [];
    const client = { client: true };
    const store = { store: true };
    const mapper = { mapper: true };
    const runner = { run: async () => ({ kind: "completed" }) };
    const prismaClient = { marker: "injected-prisma" };
    const runtime = createOpenHandsRuntime({
        env: configuredEnv(),
        prismaClient,
        createClient: options => {
            calls.push(["client", options.baseUrl, options.apiKey]);
            return client;
        },
        createStore: options => {
            calls.push(["store", options.prismaClient]);
            return store;
        },
        createMapper: options => {
            calls.push(["mapper", options.agentProfileId]);
            return mapper;
        },
        createRunner: options => {
            calls.push(["runner", options.client, options.store, options.mapper]);
            return runner;
        }
    });

    assert.equal(runtime.composed, true);
    assert.equal(runtime.runner, runner);
    assert.equal(runtime.status.executionAllowed, false);
    assert.deepEqual(calls.map(call => call[0]), ["client", "store", "mapper", "runner"]);
    assert.equal(calls[0][2], "x".repeat(48));
    assert.equal(calls[1][1], prismaClient);
    assert.equal(calls[2][1], configuredEnv().OPENHANDS_AGENT_PROFILE_ID);
    assert.deepEqual(calls[3], ["runner", client, store, mapper]);
});

test("OpenHands runtime composition rejects invalid server configuration after explicit gates", () => {
    assert.throws(() => createOpenHandsRuntime({
        env: { ...configuredEnv(), OPENHANDS_AGENT_SERVER_URL: "http://remote.example" }
    }), { code: "OPENHANDS_CONFIG_INVALID" });
});
