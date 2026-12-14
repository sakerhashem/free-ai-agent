const test = require("node:test");
const assert = require("node:assert/strict");
const { createServiceRequestGate } = require("../../src/services/serviceRequestGate");
const { createWebSearch, SAFE_TOOLS } = require("../../src/services/taskTools");

test("web_search reports a sanitized Wikipedia 429 with Retry-After metadata", async () => {
    const gate = createServiceRequestGate({ sleep: async () => {}, random: () => 0.5 });
    const webSearch = createWebSearch({
        requestGate: gate,
        httpGet: async () => {
            const error = new Error("too many requests");
            error.response = { status: 429, headers: { "retry-after": "8" } };
            throw error;
        }
    });

    await assert.rejects(webSearch({ query: "safe test" }), error => {
        assert.equal(error.name, "ExternalServiceError");
        assert.equal(error.service, "Wikipedia API");
        assert.equal(error.status, 429);
        assert.equal(error.errorCategory, "rate_limited");
        assert.equal(error.retryAfterMs, 8000);
        assert.doesNotMatch(error.message, /safe test|too many requests/i);
        return true;
    });
    assert.equal(gate.getBlockedUntil() > Date.now(), true);
    assert.deepEqual(Object.keys(SAFE_TOOLS).sort(), ["analyze_text", "web_search"]);
});

test("web research requests are serialized and a 429 cools down queued requests", async () => {
    let clock = 0;
    const waits = [];
    const gate = createServiceRequestGate({
        now: () => clock,
        sleep: async milliseconds => { waits.push(milliseconds); clock += milliseconds; },
        random: () => 0.5,
        baseDelayMs: 1000,
        maxDelayMs: 10000
    });
    let active = 0;
    let maxActive = 0;
    let calls = 0;
    const webSearch = createWebSearch({
        requestGate: gate,
        httpGet: async () => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            calls += 1;
            await new Promise(resolve => setImmediate(resolve));
            active -= 1;
            if (calls === 1) {
                const error = new Error("rate limited");
                error.response = { status: 429, headers: { "retry-after": "4" } };
                throw error;
            }
            return { data: { query: { search: [] } } };
        }
    });

    const first = webSearch({ query: "one" });
    const second = webSearch({ query: "two" });
    const outcomes = await Promise.allSettled([first, second]);
    assert.equal(maxActive, 1);
    assert.equal(outcomes[0].status, "rejected");
    assert.equal(outcomes[1].status, "fulfilled");
    assert.deepEqual(waits, [4000]);
});
