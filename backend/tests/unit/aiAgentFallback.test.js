const test = require("node:test");
const assert = require("node:assert/strict");
const {
    runModelFallback,
    modelMeetsContextRequirement,
    modelConfigurationKey,
    filterExcludedModelConfigurations
} = require("../../src/services/aiAgent");

const logger = { debug() {}, info() {}, warn() {}, error() {} };

test("requires known model context capacity for bounded verification requests", () => {
    assert.equal(modelMeetsContextRequirement({ contextLength: 8192 }, 8000), true);
    assert.equal(modelMeetsContextRequirement({ contextWindow: 8192 }, 9000), false);
    assert.equal(modelMeetsContextRequirement({ contextLength: null }, 1000), false);
    assert.equal(modelMeetsContextRequirement({ id: "unknown" }, undefined), true);
});

test("provider fallback skips a provider after its 429 and succeeds on the next provider", async () => {
    const models = [
        { provider: "Groq", id: "model-a" },
        { provider: "OpenRouter", id: "model-b" }
    ];
    const cooldown = new Set();
    const calls = [];
    const result = await runModelFallback({
        sortedModels: models,
        messages: [{ role: "user", content: "research" }],
        loggerInstance: logger,
        isInCooldown: model => cooldown.has(model.provider),
        clearCooldown: model => cooldown.delete(model.provider),
        markFailure: model => cooldown.add(model.provider),
        send: async model => {
            calls.push(model.provider);
            if (model.provider === "Groq") {
                const error = new Error("rate limit");
                error.response = { status: 429, headers: { "retry-after": "30" } };
                throw error;
            }
            return "fallback response";
        }
    });

    assert.equal(result.model.provider, "OpenRouter");
    assert.equal(result.answer, "fallback response");
    assert.deepEqual(calls, ["Groq", "OpenRouter"]);
    assert.equal(cooldown.has("Groq"), true);
});


test("all models in cooldown return a transient retry delay instead of a permanent-looking empty fallback", async () => {
    const models = [
        { provider: "Groq", id: "model-a" },
        { provider: "OpenRouter", id: "model-b" }
    ];
    const result = await runModelFallback({
        sortedModels: models,
        messages: [{ role: "user", content: "create a report" }],
        loggerInstance: logger,
        isInCooldown: () => true,
        getCooldownRemaining: model => model.provider === "Groq" ? 45000 : 12000,
        send: async () => { throw new Error("must not call a cooling-down provider"); }
    });

    assert.equal(result.model, null);
    assert.equal(result.errors.length, 0);
    assert.equal(result.cooldownRetryAfterMs, 12000);
});

test("excludes previously used model configurations when selecting an alternate verifier", () => {
    const models = [
        { provider: "Groq", id: "model-a" },
        { provider: "Gemini", id: "models/model-b" }
    ];
    const excluded = [modelConfigurationKey("groq", "MODEL-A")];
    assert.deepEqual(
        filterExcludedModelConfigurations(models, excluded),
        [models[1]]
    );
});
