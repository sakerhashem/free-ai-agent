const checkFreeModels = require("./checkFreeModels");
const saveModels = require("./modelStorage");
const { logger } = require("./logger");

let cachedModels = null;
let lastUpdated = null;
let refreshPromise = null;

const CACHE_DURATION = 10 * 60 * 1000; // 10 minuten

async function refreshCache() {
    if (refreshPromise) {
        logger.debug("Model cache refresh already running");
        return refreshPromise;
    }

    refreshPromise = (async () => {
        try {
            logger.info("Refreshing model cache");

            const models = await checkFreeModels();

            if (!Array.isArray(models)) {
                throw new Error("Invalid model check result");
            }

            cachedModels = models;
            lastUpdated = Date.now();

            logger.info("Model cache updated", {
                count: models.length
            });

            try {
                const savedModels = await saveModels(models);

                logger.info("Models saved to PostgreSQL", {
                    count: savedModels.length
                });
            } catch (storageError) {
                logger.error("Failed to save models to PostgreSQL", {
                    error: storageError
                });
            }

            return cachedModels;
        } catch (error) {
            logger.error("Model cache refresh failed", { error });

            if (cachedModels !== null) {
                logger.warn("Using previous cached models");
                return cachedModels;
            }

            throw error;
        } finally {
            refreshPromise = null;
        }
    })();

    return refreshPromise;
}

async function getAvailableModels() {
    const now = Date.now();

    if (
        cachedModels !== null &&
        lastUpdated !== null &&
        now - lastUpdated < CACHE_DURATION
    ) {
        logger.debug("Using cached models");
        return cachedModels;
    }

    return await refreshCache();
}

async function refreshAvailableModels() {
    return await refreshCache();
}

module.exports = {
    getAvailableModels,
    refreshAvailableModels
};
