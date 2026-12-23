const test = require("node:test");
const assert = require("node:assert/strict");
const { getOpenHandsRuntimeStatus } = require("../../src/services/agentRuntime/openHandsRuntimeStatus");

test("OpenHands runtime status is disabled when no Agent Server settings exist", () => {
    const status = getOpenHandsRuntimeStatus({});
    assert.equal(status.configured, false);
    assert.equal(status.agentProfileConfigured, false);
    assert.equal(status.enabled, false);
    assert.equal(status.executionAllowed, false);
    assert.equal(status.status, "disabled");
});

test("OpenHands runtime reports configuration without exposing credentials", () => {
    const status = getOpenHandsRuntimeStatus({
        OPENHANDS_AGENT_SERVER_URL: "https://agent.internal",
        OPENHANDS_AGENT_SERVER_API_KEY: "x".repeat(48),
        OPENHANDS_AGENT_PROFILE_ID: "123e4567-e89b-42d3-a456-426614174002"
    });
    assert.equal(status.configured, true);
    assert.equal(status.agentProfileConfigured, true);
    assert.equal(status.enabled, false);
    assert.equal(status.executionAllowed, false);
    assert.equal(JSON.stringify(status).includes("x".repeat(48)), false);
    assert.equal(JSON.stringify(status).includes("agent.internal"), false);
});

test("OpenHands runtime flag cannot bypass the hard execution gate", () => {
    const status = getOpenHandsRuntimeStatus({
        ENABLE_OPENHANDS_TASK_RUNTIME: "true",
        OPENHANDS_AGENT_SERVER_URL: "https://agent.internal",
        OPENHANDS_AGENT_SERVER_API_KEY: "x".repeat(48),
        OPENHANDS_AGENT_PROFILE_ID: "123e4567-e89b-42d3-a456-426614174002"
    });
    assert.equal(status.featureFlagRequested, true);
    assert.equal(status.explicitApproval, false);
    assert.equal(status.enabled, false);
    assert.equal(status.executionAllowed, false);
});

test("OpenHands runtime status reports prepared only when both gates and config are present", () => {
    const status = getOpenHandsRuntimeStatus({
        ENABLE_OPENHANDS_TASK_RUNTIME: "true",
        APPROVE_OPENHANDS_TASK_EXECUTION: "true",
        OPENHANDS_AGENT_SERVER_URL: "https://agent.internal",
        OPENHANDS_AGENT_SERVER_API_KEY: "x".repeat(48),
        OPENHANDS_AGENT_PROFILE_ID: "123e4567-e89b-42d3-a456-426614174002"
    });
    assert.equal(status.featureFlagRequested, true);
    assert.equal(status.explicitApproval, true);
    assert.equal(status.configured, true);
    assert.equal(status.enabled, true);
    assert.equal(status.executionAllowed, true);
    assert.equal(status.status, "prepared");
});

test("OpenHands runtime remains unconfigured without the required Agent Profile", () => {
    const status = getOpenHandsRuntimeStatus({
        OPENHANDS_AGENT_SERVER_URL: "https://agent.internal",
        OPENHANDS_AGENT_SERVER_API_KEY: "x".repeat(48)
    });
    assert.equal(status.serverConfigured, true);
    assert.equal(status.agentProfileConfigured, false);
    assert.equal(status.configured, false);
    assert.equal(status.executionAllowed, false);
});


test("OpenHands runtime status rejects a non-UUID Agent Profile identifier", () => {
    const status = getOpenHandsRuntimeStatus({
        OPENHANDS_AGENT_SERVER_URL: "https://agent.internal",
        OPENHANDS_AGENT_SERVER_API_KEY: "x".repeat(48),
        OPENHANDS_AGENT_PROFILE_ID: "free-ai-agent-software"
    });
    assert.equal(status.serverConfigured, true);
    assert.equal(status.agentProfileConfigured, false);
    assert.equal(status.configured, false);
    assert.equal(status.executionAllowed, false);
});
