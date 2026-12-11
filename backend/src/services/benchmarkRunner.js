
const { getAvailableModels } = require("./modelCache");
const benchmarkModel = require("./benchmarkService");
const calculateBenchmarkScores = require("./benchmarkScoring");
const { saveBenchmarkResults, completeBenchmarkRun } = require("./benchmarkPersistence");

// Onze benchmarkopdrachten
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
        console.log("Benchmark already running. Skipping this request.");
        return null;
    }

    isBenchmarkRunning = true;

    try {
        const models = await getAvailableModels();

        const availableModels = models.filter(model =>
            model.available === true &&
            model.pricingStatus === "free" &&
            model.id !== "google/lyria-3-pro-preview"
        );

        console.log(`Starting benchmarks for ${availableModels.length} models...`);

        const results = [];

        for (const model of availableModels) {
            console.log(`\nBenchmarking ${model.provider}: ${model.id}`);

            for (const testCase of testCases) {
                const result = await benchmarkModel(model, testCase);

                results.push(result);

                console.log({
                    model: result.model,
                    category: result.category,
                    success: result.success,
                    responseTime: result.responseTime,
                    error: result.error || null
                });
            }
        }

        console.log("\nBenchmark completed.");
        console.log(`Total tests: ${results.length}`);
        console.log(`Successful: ${results.filter(result => result.success).length}`);
        console.log(`Failed: ${results.filter(result => !result.success).length}`);

        // Gemiddelde responstijd per model
        const successfulResults = results.filter(result => result.success);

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

        console.log("\nAverage response time per model:");

        for (const [model, stats] of Object.entries(modelStats)) {
            const average = Math.round(stats.totalTime / stats.count);

            console.log(`${model}: ${average} ms`);
        }

        const scores = calculateBenchmarkScores(results);

        console.log("\nBenchmark scores:");
        console.dir(scores, { depth: null });

        // Save benchmark results to PostgreSQL
        const benchmarkRun = await saveBenchmarkResults(results);

        await completeBenchmarkRun(benchmarkRun.id);

        console.log("\nBenchmark results saved to PostgreSQL.");
        console.log(`Benchmark Run ID: ${benchmarkRun.id}`);
        console.log("Benchmark run completed successfully.");

        return {
            results,
            scores
        };

    } finally {
        isBenchmarkRunning = false;
    }
}

module.exports = runBenchmarks;
