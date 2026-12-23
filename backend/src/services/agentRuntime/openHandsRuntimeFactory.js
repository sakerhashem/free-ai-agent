const { readOpenHandsConfig, createOpenHandsAgentServerClient } = require("./openHandsAgentServerClient");
const { createOpenHandsExecutionStore } = require("./openHandsExecutionStore");
const { createOpenHandsCapabilityMapper } = require("./openHandsCapabilityMapper");
const { createOpenHandsExecutionRunner } = require("./openHandsExecutionRunner");

const ENABLE_FLAG = "ENABLE_OPENHANDS_TASK_RUNTIME";
const APPROVAL_FLAG = "APPROVE_OPENHANDS_TASK_EXECUTION";

function getOpenHandsRuntimeGate(env = process.env) {
    const featureFlagRequested = env[ENABLE_FLAG] === "true";
    const explicitApproval = env[APPROVAL_FLAG] === "true";
    return Object.freeze({
        featureFlagRequested,
        explicitApproval,
        allowed: featureFlagRequested && explicitApproval
    });
}

/**
 * Compose the existing OpenHands client, durable store, capability mapper and
 * runner. Construction is intentionally inert unless BOTH independent
 * environment gates are explicitly true. This factory does not start work.
 */
function createOpenHandsRuntime({
    env = process.env,
    prismaClient,
    createClient = createOpenHandsAgentServerClient,
    createStore = createOpenHandsExecutionStore,
    createMapper = createOpenHandsCapabilityMapper,
    createRunner = createOpenHandsExecutionRunner,
    runnerOptions = {}
} = {}) {
    const gate = getOpenHandsRuntimeGate(env);
    if (!gate.allowed) {
        return Object.freeze({
            composed: false,
            runner: null,
            status: Object.freeze({
                status: "disabled",
                featureFlagRequested: gate.featureFlagRequested,
                explicitApproval: gate.explicitApproval,
                executionAllowed: false
            })
        });
    }

    const config = readOpenHandsConfig(env);
    const client = createClient({ ...config });
    const store = createStore(prismaClient ? { prismaClient } : {});
    const mapper = createMapper({ agentProfileId: env.OPENHANDS_AGENT_PROFILE_ID });
    const runner = createRunner({ client, store, mapper, ...runnerOptions });

    return Object.freeze({
        composed: true,
        runner,
        status: Object.freeze({
            status: "prepared",
            featureFlagRequested: true,
            explicitApproval: true,
            executionAllowed: false
        })
    });
}

module.exports = {
    ENABLE_FLAG,
    APPROVAL_FLAG,
    getOpenHandsRuntimeGate,
    createOpenHandsRuntime
};
