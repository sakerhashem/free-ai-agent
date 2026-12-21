const test = require("node:test");
const assert = require("node:assert/strict");

const {
    shouldSkipCheck,
    HEALTHY_CACHE_DURATION,
    QUOTA_LIMIT_CACHE_DURATION,
    TRANSIENT_RATE_LIMIT_CACHE_DURATION
} = require("../../src/services/checkFreeModels");

function previousCheck({ status = "rate_limited", httpStatus = 429, error = "Too many requests", ageMs = 1000, now = 1_000_000 } = {}) {
    return {
        status,
        httpStatus,
        error,
        checkedAt: new Date(now - ageMs)
    };
}

test("rechecks transient provider rate limits after the short cooldown", () => {
    const model = { provider: "OpenRouter", id: "model-a" };
    const now = 1_000_000;

    assert.equal(
        shouldSkipCheck(model, previousCheck({ ageMs: TRANSIENT_RATE_LIMIT_CACHE_DURATION - 1 }), now),
        true
    );
    assert.equal(
        shouldSkipCheck(model, previousCheck({ ageMs: TRANSIENT_RATE_LIMIT_CACHE_DURATION + 1 }), now),
        false
    );
});

test("keeps explicit quota and billing failures cached for the long cooldown", () => {
    const model = { provider: "OpenRouter", id: "model-a" };
    const now = 1_000_000;

    assert.equal(
        shouldSkipCheck(model, previousCheck({ error: "Insufficient credits", ageMs: QUOTA_LIMIT_CACHE_DURATION - 1 }), now),
        true
    );
    assert.equal(
        shouldSkipCheck(model, previousCheck({ error: "Daily limit exceeded", ageMs: QUOTA_LIMIT_CACHE_DURATION + 1 }), now),
        false
    );
});

test("recognizes OpenRouter free-models-per-day quota errors as long cooldowns", () => {
    const model = { provider: "OpenRouter", id: "openrouter/free" };
    const now = 1_000_000;
    const error = "Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day";

    assert.equal(
        shouldSkipCheck(model, previousCheck({ error, ageMs: QUOTA_LIMIT_CACHE_DURATION - 1 }), now),
        true
    );
    assert.equal(
        shouldSkipCheck(model, previousCheck({ error, ageMs: QUOTA_LIMIT_CACHE_DURATION + 1 }), now),
        false
    );
});

test("retains the healthy model cache duration", () => {
    const model = { provider: "Gemini", id: "models/model-a" };
    const now = 1_000_000;

    assert.equal(
        shouldSkipCheck(model, previousCheck({ status: "healthy", httpStatus: 200, ageMs: HEALTHY_CACHE_DURATION - 1 }), now),
        true
    );
    assert.equal(
        shouldSkipCheck(model, previousCheck({ status: "healthy", httpStatus: 200, ageMs: HEALTHY_CACHE_DURATION + 1 }), now),
        false
    );
});

test("does not cache a rate limit indefinitely when provider-specific model is affected", () => {
    const model = { provider: "Gemini", id: "models/model-a" };
    const now = 1_000_000;

    assert.equal(
        shouldSkipCheck(model, previousCheck({ error: "Resource temporarily exhausted", ageMs: 90 * 1000 }), now),
        false
    );
});
