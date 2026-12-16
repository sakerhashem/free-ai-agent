const test = require("node:test");
const assert = require("node:assert/strict");
const {
    runModelFallback,
    modelMeetsContextRequirement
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
