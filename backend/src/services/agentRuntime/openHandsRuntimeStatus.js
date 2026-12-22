const OPENHANDS_RUNTIME_FLAG = "ENABLE_OPENHANDS_TASK_RUNTIME";

function getOpenHandsRuntimeStatus(env = process.env) {
    const configured = typeof env.OPENHANDS_AGENT_SERVER_URL === "string" &&
        env.OPENHANDS_AGENT_SERVER_URL.trim().length > 0 &&
        typeof env.OPENHANDS_AGENT_SERVER_API_KEY === "string" &&
        env.OPENHANDS_AGENT_SERVER_API_KEY.trim().length >= 32;

    return Object.freeze({
        provider: "openhands",
        phase: "preparation",
        configured,
        featureFlagRequested: env[OPENHANDS_RUNTIME_FLAG] === "true",
        enabled: false,
        executionAllowed: false,
        status: "disabled",
        message: configured
            ? "Agent Server settings are present; execution remains blocked until isolated workspace validation is complete."
            : "Agent Server is not configured; execution remains disabled."
    });
}

module.exports = {
    OPENHANDS_RUNTIME_FLAG,
    getOpenHandsRuntimeStatus
};
