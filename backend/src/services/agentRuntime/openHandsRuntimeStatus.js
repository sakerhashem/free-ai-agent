const OPENHANDS_RUNTIME_FLAG = "ENABLE_OPENHANDS_TASK_RUNTIME";
const OPENHANDS_APPROVAL_FLAG = "APPROVE_OPENHANDS_TASK_EXECUTION";

function getOpenHandsRuntimeStatus(env = process.env) {
    let serverUrlConfigured = false;
    try {
        const url = new URL(env.OPENHANDS_AGENT_SERVER_URL);
        const loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname.toLowerCase());
        serverUrlConfigured = (url.protocol === "https:" || (url.protocol === "http:" && loopback)) &&
            !url.username && !url.password && !url.search && !url.hash && url.pathname === "/";
    } catch {
        serverUrlConfigured = false;
    }
    const serverConfigured = serverUrlConfigured &&
        typeof env.OPENHANDS_AGENT_SERVER_API_KEY === "string" &&
        env.OPENHANDS_AGENT_SERVER_API_KEY.trim().length >= 32;
    const agentProfileConfigured = typeof env.OPENHANDS_AGENT_PROFILE_ID === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(env.OPENHANDS_AGENT_PROFILE_ID.trim());
    const configured = serverConfigured && agentProfileConfigured;
    const featureFlagRequested = env[OPENHANDS_RUNTIME_FLAG] === "true";
    const explicitApproval = env[OPENHANDS_APPROVAL_FLAG] === "true";
    const executionAllowed = configured && featureFlagRequested && explicitApproval;

    return Object.freeze({
        provider: "openhands",
        phase: "preparation",
        configured,
        serverConfigured,
        agentProfileConfigured,
        featureFlagRequested,
        explicitApproval,
        enabled: executionAllowed,
        executionAllowed,
        status: executionAllowed ? "prepared" : "disabled",
        message: !serverConfigured
            ? "Agent Server connection is not configured; execution remains disabled."
            : !agentProfileConfigured
                ? "Agent Server is configured, but OPENHANDS_AGENT_PROFILE_ID must be a valid profile UUID; execution remains disabled."
                : !featureFlagRequested
                    ? "Agent Server is configured; ENABLE_OPENHANDS_TASK_RUNTIME must be explicitly enabled."
                    : !explicitApproval
                        ? "OpenHands feature flag is enabled; APPROVE_OPENHANDS_TASK_EXECUTION requires separate explicit approval."
                        : "Both execution gates and Agent Profile are configured; Docker runtime availability is verified when a task starts."
    });
}

module.exports = {
    OPENHANDS_RUNTIME_FLAG,
    getOpenHandsRuntimeStatus
};
