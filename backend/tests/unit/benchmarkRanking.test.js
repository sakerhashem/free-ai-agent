
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const getBenchmarkRanking = require("../../src/services/benchmarkRanking");

function createBenchmark(overrides = {}) {
    return {
        provider: "Groq",
        model: "openai/gpt-oss-20b",
        name: "GPT OSS 20B",
        category: "coding",
        totalTests: 5,
        successfulTests: 5,
        weightedTests: 5,
        weightedSuccessfulTests: 5,
        averageResponseTime: 500,
        successTrend: "stable",
        benchmarkRuns: 5,
        ...overrides
    };
}

describe("getBenchmarkRanking", () => {
    it("returns an empty array when no benchmarks exist", async () => {
        const ranking = await getBenchmarkRanking(
            "coding",
            async () => []
        );

        assert.deepEqual(ranking, []);
    });

    it("filters benchmarks by category", async () => {
        const benchmarks = [
            createBenchmark({ category: "coding" }),
            createBenchmark({
                provider: "Gemini",
                category: "reasoning"
            })
        ];

        const ranking = await getBenchmarkRanking(
            "coding",
            async () => benchmarks
        );

        assert.equal(ranking.length, 1);
        assert.equal(ranking[0].category, "coding");
    });

    it("excludes models with fewer than three tests", async () => {
        const benchmarks = [
            {
                provider: "Gemini",
                model: "model-1",
                category: "coding",
                totalTests: 1,
                averageResponseTime: 500,
                weightedTests: 1,
                weightedSuccessfulTests: 1,
                successTrend: "insufficient_data"
            },
            {
                provider: "Groq",
                model: "model-2",
                category: "coding",
                totalTests: 0,
                averageResponseTime: 400,
                weightedTests: 0,
                weightedSuccessfulTests: 0,
                successTrend: "insufficient_data"
            }
        ];

        const ranking = await getBenchmarkRanking("coding", async () => benchmarks);

        assert.strictEqual(ranking.length, 1);
        assert.strictEqual(ranking[0].model, "model-1");
    });

    it("gives the fastest model a speed score of 100", async () => {
        const benchmarks = [
            createBenchmark({ averageResponseTime: 500 }),
            createBenchmark({
                provider: "Gemini",
                model: "gemini-fast",
                averageResponseTime: 250
            })
        ];

        const ranking = await getBenchmarkRanking(
            "coding",
            async () => benchmarks
        );

        const fastest = ranking.find(item => item.provider === "Gemini");
        const slower = ranking.find(item => item.provider === "Groq");

        assert.equal(fastest.speedScore, 100);
        assert.equal(slower.speedScore, 50);
    });

    it("calculates reliability and confidence correctly", async () => {
        const benchmarks = [
            createBenchmark({
                weightedTests: 4,
                weightedSuccessfulTests: 4
            })
        ];

        const ranking = await getBenchmarkRanking(
            "coding",
            async () => benchmarks
        );

        assert.equal(ranking[0].reliabilityScore, 75);
        assert.equal(ranking[0].confidenceScore, 50);
    });

    it("uses the correct trend score", async () => {
        const benchmarks = [
            createBenchmark({ successTrend: "improving" })
        ];

        const ranking = await getBenchmarkRanking(
            "coding",
            async () => benchmarks
        );

        assert.equal(ranking[0].trendScore, 100);
    });

    it("uses the default trend score for unknown trends", async () => {
        const benchmarks = [
            createBenchmark({ successTrend: "unknown" })
        ];

        const ranking = await getBenchmarkRanking(
            "coding",
            async () => benchmarks
        );

        assert.equal(ranking[0].trendScore, 75);
    });

    it("sorts models by overall score descending", async () => {
        const benchmarks = [
            createBenchmark({
                provider: "Slow",
                model: "slow-model",
                averageResponseTime: 1000,
                weightedSuccessfulTests: 3
            }),
            createBenchmark({
                provider: "Fast",
                model: "fast-model",
                averageResponseTime: 200,
                weightedSuccessfulTests: 5
            })
        ];

        const ranking = await getBenchmarkRanking(
            "coding",
            async () => benchmarks
        );

        assert.equal(ranking[0].provider, "Fast");
        assert.ok(
            ranking[0].overallScore >= ranking[1].overallScore
        );
    });

    it("excludes benchmarks without a response time", async () => {
        const benchmarks = [
            createBenchmark({ averageResponseTime: null }),
            createBenchmark({
                provider: "Gemini",
                averageResponseTime: 300
            })
        ];

        const ranking = await getBenchmarkRanking(
            "coding",
            async () => benchmarks
        );

        assert.equal(ranking.length, 1);
        assert.equal(ranking[0].provider, "Gemini");
    });
});
