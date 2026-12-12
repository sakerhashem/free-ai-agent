
const test = require("node:test");
const assert = require("node:assert/strict");

const selectModels = require("../../src/services/modelSelection");

const modelA = { provider: "Groq", id: "model-a" };
const modelB = { provider: "Gemini", id: "model-b" };

function benchmark(model, age = 2) {
    return {
        provider: model.provider,
        model: model.id,
        category: "coding",
        benchmarkAgeInDays: age
    };
}

function ranking(model, score = 80, confidence = 75) {
    return {
        provider: model.provider,
        model: model.id,
        overallScore: score,
        confidenceScore: confidence,
        reliabilityScore: 80
    };
}

test("handles missing and invalid input arrays safely", () => {
    const result = selectModels({
        availableModels: null,
        benchmarks: null,
        ranking: null,
        taskType: "coding"
    });

    assert.deepEqual(result.sortedModels, []);
    assert.equal(result.selectionStats.unknown, 0);
});

test("ignores models without valid provider or id", () => {
    const result = selectModels({
        availableModels: [
            modelA,
            null,
            { provider: "Groq" },
            { id: "model-c" }
        ],
        taskType: "coding"
    });

    assert.deepEqual(result.sortedModels, [modelA]);
});

test("treats invalid benchmark ages as unknown", () => {
    const result = selectModels({
        availableModels: [modelA],
        benchmarks: [
            benchmark(modelA, -1),
            benchmark(modelA, NaN),
            benchmark(modelA, Infinity)
        ],
        taskType: "coding"
    });

    assert.equal(result.selectionStats.unknown, 1);
});

test("ignores invalid ranking scores", () => {
    const result = selectModels({
        availableModels: [modelA],
        benchmarks: [benchmark(modelA)],
        ranking: [
            ranking(modelA, 120, 75)
        ],
        taskType: "coding"
    });

    assert.equal(result.selectionStats.recentLimited, 1);
    assert.equal(result.selectionStats.recentRanked, 0);
});

test("uses the freshest duplicate benchmark", () => {
    const result = selectModels({
        availableModels: [modelA],
        benchmarks: [
            benchmark(modelA, 30),
            benchmark(modelA, 2)
        ],
        ranking: [ranking(modelA)],
        taskType: "coding"
    });

    assert.equal(result.selectionStats.recentRanked, 1);
    assert.equal(result.selectionStats.outdatedRanked, 0);
});

test("uses the highest valid duplicate ranking", () => {
    const result = selectModels({
        availableModels: [modelA, modelB],
        benchmarks: [
            benchmark(modelA),
            benchmark(modelB)
        ],
        ranking: [
            ranking(modelA, 60, 60),
            ranking(modelA, 90, 80),
            ranking(modelB, 80, 80)
        ],
        taskType: "coding"
    });

    assert.equal(result.sortedModels[0].id, "model-a");
});

test("supports a custom confidence threshold", () => {
    const result = selectModels({
        availableModels: [modelA],
        benchmarks: [benchmark(modelA)],
        ranking: [ranking(modelA, 80, 70)],
        taskType: "coding",
        confidenceThreshold: 80
    });

    assert.equal(result.selectionStats.recentLowConfidence, 1);
});

test("supports a custom maximum benchmark age", () => {
    const result = selectModels({
        availableModels: [modelA],
        benchmarks: [benchmark(modelA, 20)],
        ranking: [ranking(modelA)],
        taskType: "coding",
        maxBenchmarkAgeInDays: 30
    });

    assert.equal(result.selectionStats.recentRanked, 1);
    assert.equal(result.selectionStats.outdatedRanked, 0);
});

test("uses defaults for invalid configuration values", () => {
    const result = selectModels({
        availableModels: [modelA],
        benchmarks: [benchmark(modelA, 20)],
        ranking: [ranking(modelA, 80, 60)],
        taskType: "coding",
        confidenceThreshold: 150,
        maxBenchmarkAgeInDays: -5
    });

    assert.equal(result.selectionStats.outdatedRanked, 1);
});
