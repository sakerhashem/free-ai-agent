
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const calculateBenchmarkScores = require("../../src/services/benchmarkScoring");

describe("calculateBenchmarkScores", () => {
    it("calculates success rate correctly", () => {
        const results = [
            { model: "model-a", category: "coding", success: true, responseTime: 200 },
            { model: "model-a", category: "coding", success: true, responseTime: 300 },
            { model: "model-a", category: "coding", success: false, responseTime: 0 }
        ];

        const scores = calculateBenchmarkScores(results);

        assert.equal(scores[0].successRate, 67);
        assert.equal(scores[0].totalTests, 3);
        assert.equal(scores[0].successfulTests, 2);
    });

    it("calculates average response time using successful tests only", () => {
        const results = [
            { model: "model-a", category: "coding", success: true, responseTime: 200 },
            { model: "model-a", category: "coding", success: true, responseTime: 400 },
            { model: "model-a", category: "coding", success: false, responseTime: 0 }
        ];

        const scores = calculateBenchmarkScores(results);

        assert.equal(scores[0].averageResponseTime, 300);
    });

    it("gives the fastest model a speed score of 100", () => {
        const results = [
            { model: "fast", category: "coding", success: true, responseTime: 200 },
            { model: "slow", category: "coding", success: true, responseTime: 400 }
        ];

        const scores = calculateBenchmarkScores(results);

        const fast = scores.find(model => model.model === "fast");
        const slow = scores.find(model => model.model === "slow");

        assert.equal(fast.speedScore, 100);
        assert.equal(slow.speedScore, 50);
    });

    it("calculates the overall score correctly", () => {
        const results = [
            { model: "model-a", category: "coding", success: true, responseTime: 200 },
            { model: "model-a", category: "coding", success: true, responseTime: 200 }
        ];

        const scores = calculateBenchmarkScores(results);

        assert.equal(scores[0].overallScore, 100);
    });

    it("sorts models by overall score descending", () => {
        const results = [
            { model: "slow", category: "coding", success: true, responseTime: 400 },
            { model: "fast", category: "coding", success: true, responseTime: 200 }
        ];

        const scores = calculateBenchmarkScores(results);

        assert.equal(scores[0].model, "fast");
        assert.equal(scores[1].model, "slow");
    });

    it("returns null average response time when all tests fail", () => {
        const results = [
            { model: "model-a", category: "coding", success: false, responseTime: 0 },
            { model: "model-a", category: "coding", success: false, responseTime: 0 }
        ];

        const scores = calculateBenchmarkScores(results);

        assert.equal(scores[0].successRate, 0);
        assert.equal(scores[0].averageResponseTime, null);
        assert.equal(scores[0].speedScore, 0);
        assert.equal(scores[0].overallScore, 0);
    });

    it("calculates category-specific statistics", () => {
        const results = [
            { model: "model-a", category: "coding", success: true, responseTime: 200 },
            { model: "model-a", category: "reasoning", success: false, responseTime: 0 }
        ];

        const scores = calculateBenchmarkScores(results);

        assert.equal(scores[0].categories.coding.successRate, 100);
        assert.equal(scores[0].categories.coding.averageResponseTime, 200);

        assert.equal(scores[0].categories.reasoning.successRate, 0);
        assert.equal(scores[0].categories.reasoning.averageResponseTime, null);
    });
});
