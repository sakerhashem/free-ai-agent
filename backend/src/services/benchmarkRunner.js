
const { getAvailableModels } = require("./modelCache");
const benchmarkModel = require("./benchmarkService");
const calculateBenchmarkScores = require("./benchmarkScoring");
const {
    saveBenchmarkResults,
    completeBenchmarkRun
} = require("./benchmarkPersistence");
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

let isBenchmarkRunning = false;

async function runBenchmarks() {
    if (isBenchmarkRunning) {
        logger.warn("Benchmark already running; skipping request");
        return null;
    }

    isBenchmarkRunning = true;

    try {
        const models = await getAvailableModels();

        const availableModels = models.filter(
            model =>
                model.available === true &&
                model.pricingStatus === "free" &&
                model.id !== "google/lyria-3-pro-preview"
        );

        logger.info("Starting benchmarks", {
            modelCount: availableModels.length
        });

        const results = [];

        for (const model of availableModels) {
            logger.info("Benchmarking model", {
                provider: model.provider,
                model: model.id
            });

            for (const testCase of testCases) {
                const result = await benchmarkModel(model, testCase);

                results.push(result);

                logger.info("Benchmark test completed", {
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

        logger.info("Benchmark completed", {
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
            const average = Math.round(
                stats.totalTime / stats.count
            );

            logger.info("Average model response time", {
                model,
                averageResponseTime: average
            });
        }

        const scores = calculateBenchmarkScores(results);

        logger.info("Benchmark scores calculated", {
            scores
        });

        const benchmarkRun = await saveBenchmarkResults(results);

        await completeBenchmarkRun(benchmarkRun.id);

        logger.info("Benchmark results saved to PostgreSQL", {
            benchmarkRunId: benchmarkRun.id
        });

        logger.info("Benchmark run completed successfully");

        return {
            results,
            scores
        };
    } finally {
        isBenchmarkRunning = false;
    }
}

module.exports = runBenchmarks;
