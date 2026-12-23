const OPENHANDS_RUNTIME_FLAG = "ENABLE_OPENHANDS_TASK_RUNTIME";

function getOpenHandsRuntimeStatus(env = process.env) {
    const serverConfigured = typeof env.OPENHANDS_AGENT_SERVER_URL === "string" &&
        env.OPENHANDS_AGENT_SERVER_URL.trim().length > 0 &&
        typeof env.OPENHANDS_AGENT_SERVER_API_KEY === "string" &&
        env.OPENHANDS_AGENT_SERVER_API_KEY.trim().length >= 32;
    const agentProfileConfigured = typeof env.OPENHANDS_AGENT_PROFILE_ID === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(env.OPENHANDS_AGENT_PROFILE_ID.trim());
    const configured = serverConfigured && agentProfileConfigured;

    return Object.freeze({
        provider: "openhands",
        phase: "preparation",
        configured,
        serverConfigured,
        agentProfileConfigured,
        featureFlagRequested: env[OPENHANDS_RUNTIME_FLAG] === "true",
        enabled: false,
        executionAllowed: false,
        status: "disabled",
        message: !serverConfigured
            ? "Agent Server connection is not configured; execution remains disabled."
            : !agentProfileConfigured
                ? "Agent Server is configured, but OPENHANDS_AGENT_PROFILE_ID must be a valid profile UUID; execution remains disabled."
                : "Connection and Agent Profile UUID are configured; Docker runtime availability must still be verified, and execution remains disabled."
    });
}

module.exports = {
    OPENHANDS_RUNTIME_FLAG,
    getOpenHandsRuntimeStatus
};
