
const checkFreeModels = require("./checkFreeModels");

let cachedModels = null;
let lastUpdated = null;

const CACHE_DURATION = 10 * 60 * 1000; // 10 minuten

async function getAvailableModels() {
    const now = Date.now();

    // Controleer of de cache nog geldig is
    if (
        cachedModels !== null &&
        lastUpdated !== null &&
        now - lastUpdated < CACHE_DURATION
    ) {
        console.log("Using cached models");

        return cachedModels;
    }

    console.log("Refreshing model cache...");

    // Nieuwe beschikbaarheidscontrole uitvoeren
    const models = await checkFreeModels();

    cachedModels = models;
    lastUpdated = Date.now();

    console.log(
        `Model cache updated: ${models.length} models`
    );

    return cachedModels;
}

async function refreshAvailableModels() {
    // Forceer een nieuwe controle
    cachedModels = null;
    lastUpdated = null;

    return await getAvailableModels();
}

module.exports = {
    getAvailableModels,
    refreshAvailableModels
};
