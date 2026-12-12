
const getAllModels = require("./modelDiscovery");
const filterFreeModels = require("./freeModelFilter");
const checkModelHealth = require("./modelHealthCheck");
const { logger } = require("./logger");

const CONCURRENCY_LIMIT = 3;

async function checkFreeModels() {
    const allModels = await getAllModels();
    const freeModels = filterFreeModels(allModels);

    const results = [];

    for (
        let i = 0;
        i < freeModels.length;
        i += CONCURRENCY_LIMIT
    ) {
        const batch = freeModels.slice(
            i,
            i + CONCURRENCY_LIMIT
        );

        logger.info("Checking model batch", {
            start: i + 1,
            end: i + batch.length
        });

        const batchResults = await Promise.all(
            batch.map(async (model) => {
                try {
                    const result = await checkModelHealth(model);

                    return {
                        ...model,
                        available: result.available,
                        status: result.status,
                        error: result.error || null,
                        httpStatus: result.httpStatus || null
                    };
                } catch (error) {
                    return {
                        ...model,
                        available: false,
                        status: "error",
                        error: error.message,
                        httpStatus: null
                    };
                }
            })
        );

        results.push(...batchResults);
    }

    return results;
}

module.exports = checkFreeModels;
