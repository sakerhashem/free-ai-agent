const test = require("node:test");
const assert = require("node:assert/strict");
const {
    calculateRetryDelay,
    classifyExternalError,
    getRetryAfterMs
} = require("../../src/services/retryPolicy");

test("classifies 429 as a retryable rate limit and 400 as permanent", () => {
    assert.deepEqual(classifyExternalError({ response: { status: 429 } }), {
        category: "rate_limited", retryable: true, status: 429
    });
    assert.equal(classifyExternalError({ response: { status: 400 } }).retryable, false);
    assert.equal(classifyExternalError({ response: { status: 503 } }).category, "transient");
});

test("parses Retry-After seconds and HTTP dates", () => {
    assert.equal(getRetryAfterMs({ headers: { "retry-after": "12" } }, 0), 12000);
    assert.equal(getRetryAfterMs({ headers: { "Retry-After": new Date(12000).toUTCString() } }, 0), 12000);
    assert.equal(getRetryAfterMs({ headers: {} }, 0), null);
});

test("uses bounded exponential backoff with jitter and honors Retry-After", () => {
    assert.equal(calculateRetryDelay({ attempt: 1, baseDelayMs: 1000, maxDelayMs: 10000, random: () => 0.5 }), 1000);
    assert.equal(calculateRetryDelay({ attempt: 3, baseDelayMs: 1000, maxDelayMs: 10000, random: () => 0 }), 3200);
    assert.equal(calculateRetryDelay({ attempt: 9, baseDelayMs: 1000, maxDelayMs: 5000, random: () => 1 }), 5000);
    assert.equal(calculateRetryDelay({ attempt: 1, retryAfterMs: 6000, baseDelayMs: 1000, maxDelayMs: 10000, random: () => 0 }), 6000);
});
