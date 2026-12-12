
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { createBenchmarkRunner } = require(
    "../../src/services/benchmarkRunner"
);

function createDependencies(overrides = {}) {
    const calls = {
        started: 0,
        saved: 0,
        completed: 0,
        failed: 0,
        benchmarked: 0
    };

    const dependencies = {
        getAvailableModels: async () => [
            {
                id: "test-model",
                provider: "test-provider",
                available: true,
                pricingStatus: "free"
            }
        ],

        benchmarkModel: async (model, testCase) => {
            calls.benchmarked++;

            return {
                model: model.id,
                provider: model.provider,
                category: testCase.category,
                success: true,
                responseTime: 100
            };
        },

        calculateBenchmarkScores: () => [{ score: 100 }],

        persistence: {
            startBenchmarkRun: async () => {
                calls.started++;
                return { id: 123 };
            },

            saveBenchmarkResults: async () => {
                calls.saved++;
            },

            completeBenchmarkRun: async () => {
                calls.completed++;
                return {
                    id: 123,
                    status: "completed",
                    durationMs: 300
                };
            },

            failBenchmarkRun: async () => {
                calls.failed++;
            }
        },

        logger: {
            info: () => {},
            warn: () => {},
            error: () => {}
        }
    };

    Object.assign(dependencies, overrides);

    return { dependencies, calls };
}

describe("createBenchmarkRunner", () => {
    it("completes and persists a successful benchmark run", async () => {
        const { dependencies, calls } = createDependencies();
        const runBenchmarks = createBenchmarkRunner(dependencies);

        const result = await runBenchmarks();

        assert.equal(result.benchmarkRun.status, "completed");
        assert.equal(result.results.length, 3);
        assert.equal(calls.started, 1);
        assert.equal(calls.benchmarked, 3);
        assert.equal(calls.saved, 1);
        assert.equal(calls.completed, 1);
        assert.equal(calls.failed, 0);
    });

    it("marks the benchmark run as failed when benchmarking throws", async () => {
        const error = new Error("Benchmark provider failed");

        const { dependencies, calls } = createDependencies({
            benchmarkModel: async () => {
                throw error;
            }
        });

        const runBenchmarks = createBenchmarkRunner(dependencies);

        await assert.rejects(runBenchmarks(), error);

        assert.equal(calls.started, 1);
        assert.equal(calls.failed, 1);
        assert.equal(calls.completed, 0);
    });

    it("prevents concurrent benchmark runs", async () => {
        let releaseModels;

        const modelsPromise = new Promise(resolve => {
            releaseModels = resolve;
        });

        const { dependencies, calls } = createDependencies({
            getAvailableModels: () => modelsPromise
        });

        const runBenchmarks = createBenchmarkRunner(dependencies);

        const firstRun = runBenchmarks();
        const secondRun = await runBenchmarks();

        assert.equal(secondRun, null);
        assert.equal(calls.started, 1);

        releaseModels([
            {
                id: "test-model",
                provider: "test-provider",
                available: true,
                pricingStatus: "free"
            }
        ]);

        await firstRun;

        assert.equal(calls.completed, 1);
    });
});
