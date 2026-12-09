
const checkFreeModels = require("./checkFreeModels");
const saveModels = require("./modelStorage");

let cachedModels = null;
let lastUpdated = null;
let refreshPromise = null;

const CACHE_DURATION = 10 * 60 * 1000; // 10 minuten

// Voer een nieuwe controle uit
async function refreshCache() {

    // Voorkom meerdere gelijktijdige controles
    if (refreshPromise) {
        console.log("Model cache refresh already running...");
        return refreshPromise;
    }

    refreshPromise = (async () => {
        try {
            console.log("Refreshing model cache...");

            const models = await checkFreeModels();

            if (!Array.isArray(models)) {
                throw new Error("Invalid model check result");
            }

            // Bewaar de nieuwe resultaten in de cache
            cachedModels = models;
            lastUpdated = Date.now();

            console.log(
                `Model cache updated: ${models.length} models`
            );

            // Bewaar de modellen ook in PostgreSQL
            try {
                const savedModels = await saveModels(models);

                console.log(
                    `${savedModels.length} models saved to PostgreSQL`
                );
            } catch (storageError) {
                console.error(
                    "Failed to save models to PostgreSQL:",
                    storageError.message
                );
            }

            return cachedModels;

        } catch (error) {
            console.error(
                "Model cache refresh failed:",
                error.message
            );

            // Behoud de vorige cache als die beschikbaar is
            if (cachedModels !== null) {
                console.log("Using previous cached models");
                return cachedModels;
            }

            throw error;

        } finally {
            refreshPromise = null;
        }
    })();

    return refreshPromise;
}

// Haal beschikbare modellen op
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

    return await refreshCache();
}

// Forceer een nieuwe controle zonder de oude cache vooraf te wissen
async function refreshAvailableModels() {
    return await refreshCache();
}

module.exports = {
    getAvailableModels,
    refreshAvailableModels
};
