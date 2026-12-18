const prisma = require("../database/prismaClient");

const WORKER_CONFIG = Object.freeze([
    { key: "TASK_WORKER_POLL_INTERVAL_MS", label: "Polling interval", min: 250, max: 60000, fallback: 5000 },
    { key: "TASK_WORKER_CONCURRENCY", label: "Concurrency", min: 1, max: 10, fallback: 2 },
    { key: "TASK_WORKER_LEASE_DURATION_MS", label: "Lease duration", min: 5000, max: 900000, fallback: 120000 },
    { key: "TASK_WORKER_SHUTDOWN_TIMEOUT_MS", label: "Shutdown timeout", min: 1000, max: 300000, fallback: 30000 },
    { key: "TASK_WORKER_RETRY_BACKOFF_BASE_MS", label: "Retry backoff base", min: 500, max: 60000, fallback: 5000 }
]);

function inspectWorkerConfig(env = process.env) {
    const values = {};
    const issues = [];

    for (const setting of WORKER_CONFIG) {
        const raw = env[setting.key];
        const value = raw === undefined || String(raw).trim() === ""
            ? setting.fallback
            : Number(raw);
        const valid = Number.isInteger(value) && value >= setting.min && value <= setting.max;

        values[setting.key] = valid ? value : null;
        if (!valid) {
            issues.push({
                key: setting.key,
                label: setting.label,
                message: `${setting.key} must be an integer between ${setting.min} and ${setting.max}.`
            });
        }
    }

    return { valid: issues.length === 0, values, issues };
}

async function getWorkerReadiness({
    prismaClient = prisma,
    env = process.env
} = {}) {
    const config = inspectWorkerConfig(env);
    let databaseConnected = false;

    try {
        if (typeof prismaClient.$queryRawUnsafe !== "function") {
            throw new Error("Database health check is unavailable.");
        }
        await prismaClient.$queryRawUnsafe("SELECT 1");
        databaseConnected = true;
    } catch {
        databaseConnected = false;
    }

    const embeddedWorkerEnabled = String(env.ENABLE_EMBEDDED_WORKER || "").toLowerCase() === "true";
    const tavilyConfigured = typeof env.TAVILY_API_KEY === "string" && env.TAVILY_API_KEY.trim().length > 0;
    const reportSecretValid = typeof env.TASK_REPORT_HMAC_SECRET === "string" && Buffer.byteLength(env.TASK_REPORT_HMAC_SECRET, "utf8") >= 32;
    const checks = [
        {
            id: "database",
            label: "Database connection",
            status: databaseConnected ? "passed" : "failed",
            message: databaseConnected ? "Database connection is responding." : "Database connection check failed."
        },
        {
            id: "configuration",
            label: "Worker configuration",
            status: config.valid ? "passed" : "failed",
            message: config.valid ? "Worker settings are within supported limits." : "One or more worker settings need correction."
        },
        {
            id: "web-research",
            label: "Web research provider",
            status: tavilyConfigured ? "passed" : "failed",
            message: tavilyConfigured ? "Tavily Search and Extract are configured." : "TAVILY_API_KEY is missing; live web research cannot run."
        },
        {
            id: "report-signing",
            label: "Research report signing",
            status: reportSecretValid ? "passed" : "failed",
            message: reportSecretValid ? "Report signing secret is configured." : "TASK_REPORT_HMAC_SECRET must contain at least 32 bytes."
        },
        {
            id: "activation",
            label: "Embedded worker activation",
            status: embeddedWorkerEnabled ? "enabled" : "disabled",
            message: embeddedWorkerEnabled
                ? "Embedded worker activation is enabled in the server environment."
                : "Embedded worker is disabled. A standalone worker can still be operated separately."
        }
    ];

    const ready = databaseConnected && config.valid && tavilyConfigured && reportSecretValid;
    return {
        ready,
        status: ready ? "ready" : "not_ready",
        checkedAt: new Date().toISOString(),
        checks,
        configuration: {
            valid: config.valid,
            values: config.values,
            issues: config.issues
        },
        activation: {
            embeddedWorkerEnabled,
            automaticExecutionRequiresTaskOptIn: true
        }
    };
}

module.exports = {
    getWorkerReadiness,
    inspectWorkerConfig,
    WORKER_CONFIG
};
