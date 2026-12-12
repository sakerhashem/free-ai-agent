
const modelCache = require("./modelCache");
const benchmarkService = require("./benchmarkService");
const benchmarkScoring = require("./benchmarkScoring");
const benchmarkPersistence = require("./benchmarkPersistence");
const { logger } = require("./logger");

const testCases = [
    {
        category: "coding",
        prompt: "Write a JavaScript function that reverses a string. Return only the code."
    },
    {
        category: "reasoning",
        prompt: "A shop gives a 20% discount on a product costing 100 euros. What is the final price? Explain briefly."
    },
    {
        category: "general",
        prompt: "Explain in simple terms what an API is."
    }
];

function createBenchmarkRunner(dependencies = {}) {
    const getAvailableModels =
        dependencies.getAvailableModels || modelCache.getAvailableModels;

    const benchmarkModel =
        dependencies.benchmarkModel || benchmarkService;

    const calculateBenchmarkScores =
        dependencies.calculateBenchmarkScores || benchmarkScoring;

    const {
        startBenchmarkRun,
        saveBenchmarkResults,
        completeBenchmarkRun,
        failBenchmarkRun
    } = dependencies.persistence || benchmarkPersistence;

    const log = dependencies.logger || logger;

    let isBenchmarkRunning = false;

    async function runBenchmarks() {
        if (isBenchmarkRunning) {
            log.warn("Benchmark already running; skipping request");
            return null;
        }

        isBenchmarkRunning = true;

        let benchmarkRun = null;

        try {
            benchmarkRun = await startBenchmarkRun();

            log.info("Benchmark run started", {
                benchmarkRunId: benchmarkRun.id
            });

            const models = await getAvailableModels();

            const availableModels = models.filter(
                model =>
                    model.available === true &&
                    model.pricingStatus === "free" &&
                    model.id !== "google/lyria-3-pro-preview"
            );

            log.info("Starting benchmarks", {
                modelCount: availableModels.length,
                benchmarkRunId: benchmarkRun.id
            });

            const results = [];

            for (const model of availableModels) {
                log.info("Benchmarking model", {
                    provider: model.provider,
                    model: model.id
                });

                for (const testCase of testCases) {
                    const result = await benchmarkModel(model, testCase);
                    results.push(result);

                    log.info("Benchmark test completed", {
                        model: result.model,
                        category: result.category,
                        success: result.success,
                        responseTime: result.responseTime
                    });
                }
            }

            const successfulResults = results.filter(
                result => result.success
            );

            log.info("Benchmark completed", {
                total: results.length,
                successful: successfulResults.length,
                failed: results.length - successfulResults.length
            });

            const modelStats = {};

            for (const result of successfulResults) {
                if (!modelStats[result.model]) {
                    modelStats[result.model] = {
                        totalTime: 0,
                        count: 0
                    };
                }

                modelStats[result.model].totalTime += result.responseTime;
                modelStats[result.model].count++;
            }

            for (const [model, stats] of Object.entries(modelStats)) {
                log.info("Average model response time", {
                    model,
                    averageResponseTime: Math.round(
                        stats.totalTime / stats.count
                    )
                });
            }

            const scores = calculateBenchmarkScores(results);

            log.info("Benchmark scores calculated", { scores });

            await saveBenchmarkResults(benchmarkRun.id, results);

            const completedRun = await completeBenchmarkRun(
                benchmarkRun.id,
                results
            );

            log.info("Benchmark results saved to PostgreSQL", {
                benchmarkRunId: completedRun.id,
                status: completedRun.status,
                durationMs: completedRun.durationMs
            });

            log.info("Benchmark run completed successfully");

            return {
                results,
                scores,
                benchmarkRun: completedRun
            };
        } catch (error) {
            if (benchmarkRun) {
                try {
                    await failBenchmarkRun(benchmarkRun.id, error);

                    log.error("Benchmark run marked as failed", {
                        benchmarkRunId: benchmarkRun.id,
                        error
                    });
                } catch (persistenceError) {
                    log.error("Could not update failed benchmark run", {
                        benchmarkRunId: benchmarkRun.id,
                        error: persistenceError
                    });
                }
            }

            throw error;
        } finally {
            isBenchmarkRunning = false;
        }
    }

    return runBenchmarks;
}

const runBenchmarks = createBenchmarkRunner();

module.exports = runBenchmarks;
module.exports.createBenchmarkRunner = createBenchmarkRunner;
