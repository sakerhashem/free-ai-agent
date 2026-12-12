
const test = require("node:test");
const assert = require("node:assert/strict");

const selectModels = require("../../src/services/modelSelection");

function createModel(id) {
    return {
        id,
        provider: "Groq",
        available: true
    };
}

function createBenchmark(id, age = 2) {
    return {
        model: id,
        provider: "Groq",
        category: "coding",
        benchmarkAgeInDays: age
    };
}

function createRanking(id, score, confidence) {
    return {
        model: id,
        provider: "Groq",
        category: "coding",
        overallScore: score,
        confidenceScore: confidence,
        reliabilityScore: 80
    };
}

function selectIds(models, benchmarks, ranking) {
    const result = selectModels({
        availableModels: models,
        benchmarks,
        ranking,
        taskType: "coding"
    });

    return result.sortedModels.map(model => model.id);
}

test("Prioritizes recent models with high confidence", () => {
    const models = [
        createModel("model-a"),
        createModel("model-b")
    ];

    const benchmarks = [
        createBenchmark("model-a"),
        createBenchmark("model-b")
    ];

    const ranking = [
        createRanking("model-a", 80, 90),
        createRanking("model-b", 95, 70)
    ];

    assert.deepEqual(
        selectIds(models, benchmarks, ranking),
        ["model-b", "model-a"]
    );
});

test("Places low-confidence models after high-confidence models", () => {
    const models = [
        createModel("model-a"),
        createModel("model-b")
    ];

    const benchmarks = [
        createBenchmark("model-a"),
        createBenchmark("model-b")
    ];

    const ranking = [
        createRanking("model-a", 99, 40),
        createRanking("model-b", 80, 75)
    ];

    assert.deepEqual(
        selectIds(models, benchmarks, ranking),
        ["model-b", "model-a"]
    );
});

test("Prioritizes recent benchmarks over outdated benchmarks", () => {
    const models = [
        createModel("model-a"),
        createModel("model-b")
    ];

    const benchmarks = [
        createBenchmark("model-a", 30),
        createBenchmark("model-b", 2)
    ];

    const ranking = [
        createRanking("model-a", 99, 90),
        createRanking("model-b", 80, 70)
    ];

    assert.deepEqual(
        selectIds(models, benchmarks, ranking),
        ["model-b", "model-a"]
    );
});

test("Keeps models without benchmarks as fallback", () => {
    const models = [
        createModel("model-a"),
        createModel("model-b")
    ];

    const benchmarks = [
        createBenchmark("model-a")
    ];

    const ranking = [
        createRanking("model-a", 90, 80)
    ];

    assert.deepEqual(
        selectIds(models, benchmarks, ranking),
        ["model-a", "model-b"]
    );
});

test("Places recent models without valid ranking after ranked models", () => {
    const models = [
        createModel("model-a"),
        createModel("model-b")
    ];

    const benchmarks = [
        createBenchmark("model-a"),
        createBenchmark("model-b")
    ];

    const ranking = [
        createRanking("model-a", 90, 80)
    ];

    assert.deepEqual(
        selectIds(models, benchmarks, ranking),
        ["model-a", "model-b"]
    );
});

test("Uses confidence as tie-breaker when overall scores are equal", () => {
    const models = [
        createModel("model-a"),
        createModel("model-b")
    ];

    const benchmarks = [
        createBenchmark("model-a"),
        createBenchmark("model-b")
    ];

    const ranking = [
        createRanking("model-a", 90, 60),
        createRanking("model-b", 90, 95)
    ];

    assert.deepEqual(
        selectIds(models, benchmarks, ranking),
        ["model-b", "model-a"]
    );
});

test("Returns selection statistics", () => {
    const result = selectModels({
        availableModels: [
            createModel("model-a"),
            createModel("model-b"),
            createModel("model-c")
        ],
        benchmarks: [
            createBenchmark("model-a"),
            createBenchmark("model-b")
        ],
        ranking: [
            createRanking("model-a", 90, 80),
            createRanking("model-b", 80, 30)
        ],
        taskType: "coding"
    });

    assert.deepEqual(result.selectionStats, {
        recentRanked: 1,
        recentLowConfidence: 1,
        recentLimited: 0,
        unknown: 1,
        outdatedRanked: 0,
        outdatedLowConfidence: 0,
        outdatedLimited: 0
    });
});
