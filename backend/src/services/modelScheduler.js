
const cron = require("node-cron");
const { refreshAvailableModels } = require("./modelCache");

function startModelScheduler() {
    // Elke 10 minuten de modelcache vernieuwen
    cron.schedule("*/10 * * * *", async () => {
        console.log("Scheduled model refresh started...");

        try {
            const models = await refreshAvailableModels();

            console.log(
                `Scheduled refresh completed: ${models.length} models checked`
            );
        } catch (error) {
            console.error(
                "Scheduled model refresh failed:",
                error.message
            );
        }
    });

    console.log("Model scheduler started.");
}

module.exports = startModelScheduler;
