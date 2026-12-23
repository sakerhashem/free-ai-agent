const OPENHANDS_RUNTIME_FLAG = "ENABLE_OPENHANDS_TASK_RUNTIME";

function getOpenHandsRuntimeStatus(env = process.env) {
    const serverConfigured = typeof env.OPENHANDS_AGENT_SERVER_URL === "string" &&
        env.OPENHANDS_AGENT_SERVER_URL.trim().length > 0 &&
        typeof env.OPENHANDS_AGENT_SERVER_API_KEY === "string" &&
        env.OPENHANDS_AGENT_SERVER_API_KEY.trim().length >= 32;
    const agentProfileConfigured = typeof env.OPENHANDS_AGENT_PROFILE_ID === "string" &&
        /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(env.OPENHANDS_AGENT_PROFILE_ID.trim());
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
                ? "Agent Server is configured, but OPENHANDS_AGENT_PROFILE_ID is missing or invalid; execution remains disabled."
                : "Agent Server and Agent Profile are configured; execution remains blocked until isolated workspace validation is complete."
    });
}

module.exports = {
    OPENHANDS_RUNTIME_FLAG,
    getOpenHandsRuntimeStatus
};
