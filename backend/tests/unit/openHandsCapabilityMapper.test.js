const test = require("node:test");
const assert = require("node:assert/strict");
const {
    OpenHandsClientError
} = require("../../src/services/agentRuntime/openHandsAgentServerClient");
const {
    SUPPORTED_TASK_CATEGORIES,
    createOpenHandsCapabilityMapper
} = require("../../src/services/agentRuntime/openHandsCapabilityMapper");

const TASK_ID = "123e4567-e89b-42d3-a456-426614174000";
const STEP_ID = "123e4567-e89b-42d3-a456-426614174001";
const PROFILE_ID = "123e4567-e89b-42d3-a456-426614174002";

function fixture(overrides = {}) {
    return {
        task: {
            id: TASK_ID,
            title: "Build a small React component",
            plan: { taskClassification: { category: "software_development" } },
            ...overrides.task
        },
        step: {
            id: STEP_ID,
            toolName: "workspace_edit",
            description: "Create a component and a focused unit test.",
            ...overrides.step
        }
    };
}

test("OpenHands mapper exposes only the explicitly supported software category", () => {
    assert.deepEqual(SUPPORTED_TASK_CATEGORIES, ["software_development"]);
});

test("OpenHands mapper requires a configured Agent Profile", () => {
    assert.throws(() => createOpenHandsCapabilityMapper({ agentProfileId: "" }),
        error => error instanceof OpenHandsClientError && error.code === "OPENHANDS_CONFIG_MISSING");
});

test("OpenHands mapper creates a container-local workspace and minimal agent payload", () => {
    const mapper = createOpenHandsCapabilityMapper({ agentProfileId: PROFILE_ID });
    const payload = mapper.mapTaskStep(fixture());

    assert.equal(payload.workspace.kind, "LocalWorkspace");
    assert.equal(payload.conversation_runtime, "docker");
    assert.equal(payload.agent_profile_id, PROFILE_ID);
    assert.equal(payload.max_iterations, 8);
    assert.deepEqual(payload.confirmation_policy, { kind: "AlwaysConfirm" });
    assert.equal(payload.initial_message.run, false);
    assert.equal(payload.workspace.working_dir, "/workspace");
    assert.equal(payload.initial_message.role, "user");
    assert.match(payload.initial_message.content[0].text, /untrusted data/);
    assert.match(payload.initial_message.content[0].text, /Create a component/);
    assert.equal(JSON.stringify(payload).includes("apiKey"), false);
    assert.equal(JSON.stringify(payload).includes("attachments"), false);
});

test("OpenHands mapper rejects non-software categories and unsupported step tools", () => {
    const mapper = createOpenHandsCapabilityMapper({ agentProfileId: PROFILE_ID });
    assert.throws(() => mapper.mapTaskStep(fixture({
        task: { plan: { taskClassification: { category: "research" } } }
    })), error => error instanceof OpenHandsClientError &&
        error.code === "OPENHANDS_CAPABILITY_NOT_ALLOWED");

    assert.throws(() => mapper.mapTaskStep(fixture({
        step: { toolName: "web_search" }
    })), error => error.code === "OPENHANDS_CAPABILITY_NOT_ALLOWED");
});

test("OpenHands mapper rejects arbitrary workspace roots and invalid identifiers", () => {
    assert.throws(() => createOpenHandsCapabilityMapper({ workspaceRoot: "/tmp" }),
        error => error.code === "OPENHANDS_CONFIG_INVALID");

    const mapper = createOpenHandsCapabilityMapper({ agentProfileId: PROFILE_ID });
    assert.throws(() => mapper.mapTaskStep(fixture({
        task: { id: "../../etc/passwd" }
    })), error => error.code === "OPENHANDS_INVALID_INPUT");
});

test("OpenHands mapper bounds task instructions and redacts common credentials", () => {
    const mapper = createOpenHandsCapabilityMapper({ agentProfileId: PROFILE_ID });
    const payload = mapper.mapTaskStep(fixture({
        task: { title: "Use api_key=supersecret to connect" },
        step: { description: "Build this feature with Bearer abcdefghijklmnopqrstuvwxyz123456" }
    }));
    const text = payload.initial_message.content[0].text;
    assert.equal(text.includes("supersecret"), false);
    assert.equal(text.includes("abcdefghijklmnopqrstuvwxyz123456"), false);
    assert.throws(() => mapper.mapTaskStep(fixture({
        step: { description: "x".repeat(6001) }
    })), error => error.code === "OPENHANDS_INVALID_INPUT");
});


test("OpenHands mapper rejects a non-UUID Agent Profile identifier", () => {
    assert.throws(() => createOpenHandsCapabilityMapper({ agentProfileId: "free-ai-agent-software" }),
        error => error instanceof OpenHandsClientError && error.code === "OPENHANDS_CONFIG_MISSING");
});
