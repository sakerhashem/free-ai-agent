
const cron = require("node-cron");
const { refreshAvailableModels } = require("./modelCache");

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

function startModelScheduler() {
    // Voer direct een eerste controle uit bij het opstarten
    refreshModels();

    // Herhaal de controle iedere 30 minuten
    cron.schedule("*/30 * * * *", () => {
        refreshModels();
    });

    console.log("Model scheduler started (every 30 minutes).");
}

module.exports = startModelScheduler;
