
const cron = require("node-cron");
const { refreshAvailableModels } = require("./modelCache");
const runBenchmarks = require("./benchmarkRunner");

async function refreshModels() {
    console.log("Model refresh started...");

    try {
        const models = await refreshAvailableModels();

        console.log(
            `Model refresh completed: ${models.length} models checked`
        );
    } catch (error) {
        console.error(
            "Model refresh failed:",
            error.message
        );
    }
}

async function runDailyBenchmarks() {
    console.log("Daily benchmark started...");

    try {
        await runBenchmarks();

        console.log("Daily benchmark completed.");
    } catch (error) {
        console.error(
            "Daily benchmark failed:",
            error.message
        );
    }
}

function startModelScheduler() {
    // Eerste modelcontrole bij het opstarten
    refreshModels();

    // Modelcontrole iedere 30 minuten
    cron.schedule("*/30 * * * *", () => {
        refreshModels();
    });

    // Benchmarks iedere dag om 03:00
    cron.schedule("0 3 * * *", () => {
        runDailyBenchmarks();
    });

    console.log("Model scheduler started (every 30 minutes).");
    console.log("Benchmark scheduler started (daily at 03:00).");
}

module.exports = startModelScheduler;
