const cron = require("node-cron");
const { refreshAvailableModels } = require("./modelCache");
const runBenchmarks = require("./benchmarkRunner");
const { logger } = require("./logger");

async function refreshModels() {
    logger.info("Model refresh started");

    try {
        const models = await refreshAvailableModels();

        logger.info("Model refresh completed", {
            modelsChecked: models.length
        });
    } catch (error) {
        logger.error("Model refresh failed", { error });
    }
}

async function runDailyBenchmarks() {
    logger.info("Daily benchmark started");

    try {
        await runBenchmarks();

        logger.info("Daily benchmark completed");
    } catch (error) {
        logger.error("Daily benchmark failed", { error });
    }
}

function startModelScheduler() {
    refreshModels();

    cron.schedule("*/30 * * * *", () => {
        refreshModels();
    });

    cron.schedule("0 3 * * *", () => {
        runDailyBenchmarks();
    });

    logger.info("Model scheduler started", {
        refreshIntervalMinutes: 30,
        benchmarkSchedule: "Daily at 03:00"
    });
}

module.exports = startModelScheduler;
