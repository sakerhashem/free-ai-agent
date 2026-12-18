const test = require("node:test");
const assert = require("node:assert/strict");
const { getWorkerReadiness, inspectWorkerConfig } = require("../../src/services/workerReadinessService");

function makePrisma({ fail = false } = {}) {
    return {
        $queryRawUnsafe: async query => {
            assert.equal(query, "SELECT 1");
            if (fail) throw new Error("database unavailable");
            return [{ "?column?": 1 }];
        }
    };
}

test("accepts defaults and valid bounded worker configuration", () => {
    const result = inspectWorkerConfig({
        TASK_WORKER_CONCURRENCY: "4",
        TASK_WORKER_POLL_INTERVAL_MS: "1000"
    });
    assert.equal(result.valid, true);
    assert.equal(result.values.TASK_WORKER_CONCURRENCY, 4);
    assert.equal(result.values.TASK_WORKER_LEASE_DURATION_MS, 120000);
    assert.deepEqual(result.issues, []);
});

test("rejects malformed and out-of-range worker configuration without exposing raw values", () => {
    const result = inspectWorkerConfig({
        TASK_WORKER_CONCURRENCY: "100",
        TASK_WORKER_POLL_INTERVAL_MS: "not-a-number"
    });
    assert.equal(result.valid, false);
    assert.equal(result.values.TASK_WORKER_CONCURRENCY, null);
    assert.equal(result.values.TASK_WORKER_POLL_INTERVAL_MS, null);
    assert.equal(result.issues.length, 2);
    assert.equal(JSON.stringify(result).includes("not-a-number"), false);
});

test("reports ready when database and configuration checks pass without enabling the worker", async () => {
    const result = await getWorkerReadiness({
        prismaClient: makePrisma(),
        env: { ENABLE_EMBEDDED_WORKER: "false", TAVILY_API_KEY: "test-key", TASK_REPORT_HMAC_SECRET: "x".repeat(32) }
    });
    assert.equal(result.ready, true);
    assert.equal(result.status, "ready");
    assert.equal(result.activation.embeddedWorkerEnabled, false);
    assert.equal(result.checks.find(check => check.id === "activation").status, "disabled");
    assert.equal(result.checks.find(check => check.id === "web-research").status, "passed");
    assert.equal(result.checks.find(check => check.id === "report-signing").status, "passed");
});

test("reports not ready when the database is unavailable", async () => {
    const result = await getWorkerReadiness({
        prismaClient: makePrisma({ fail: true }),
        env: {}
    });
    assert.equal(result.ready, false);
    assert.equal(result.status, "not_ready");
    assert.equal(result.checks.find(check => check.id === "database").status, "failed");
});

test("reports not ready for invalid worker configuration", async () => {
    const result = await getWorkerReadiness({
        prismaClient: makePrisma(),
        env: { TASK_WORKER_CONCURRENCY: "0" }
    });
    assert.equal(result.ready, false);
    assert.equal(result.configuration.valid, false);
    assert.equal(result.checks.find(check => check.id === "configuration").status, "failed");
});


test("reports not ready when the web research provider is not configured", async () => {
    const result = await getWorkerReadiness({
        prismaClient: makePrisma(),
        env: { TASK_REPORT_HMAC_SECRET: "x".repeat(32) }
    });
    assert.equal(result.ready, false);
    assert.equal(result.checks.find(check => check.id === "web-research").status, "failed");
});

test("reports not ready when the report signing secret is missing or too short", async () => {
    const result = await getWorkerReadiness({
        prismaClient: makePrisma(),
        env: { TAVILY_API_KEY: "test-key", TASK_REPORT_HMAC_SECRET: "short" }
    });
    assert.equal(result.ready, false);
    assert.equal(result.checks.find(check => check.id === "report-signing").status, "failed");
    assert.equal(JSON.stringify(result).includes("test-key"), false);
    assert.equal(JSON.stringify(result).includes("short"), false);
});
