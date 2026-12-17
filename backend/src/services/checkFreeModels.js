
const getAllModels = require("./modelDiscovery");
const filterFreeModels = require("./freeModelFilter");
const checkModelHealth = require("./modelHealthCheck");
const { logger } = require("./logger");

const CONCURRENCY_LIMIT = 3;

async function checkFreeModels() {
    const allModels = await getAllModels();
    const freeModels = filterFreeModels(allModels);

    logger.info("Free model discovery completed", {
        discovered: allModels.length,
        free: freeModels.length,
        providers: [...new Set(allModels.map(model => model.provider))]
    });

    const results = [];

    for (let i = 0; i < freeModels.length; i += CONCURRENCY_LIMIT) {
        const batch = freeModels.slice(i, i + CONCURRENCY_LIMIT);

        const batchResults = await Promise.all(
            batch.map(async model => {
                let result;

                try {
                    result = await checkModelHealth(model);
                } catch (error) {
                    result = {
                        available: false,
                        status: "error",
                        error: error.message,
                        httpStatus: error.response?.status || null
                    };
                }

                logger.info("Model health check result", {
                    provider: model.provider,
                    model: model.id,
                    available: result.available === true,
                    status: result.status,
                    httpStatus: result.httpStatus || null,
                    error: result.error
                        ? String(result.error).slice(0, 300)
                        : null
                });

                return {
                    ...model,
                    available: result.available === true,
                    status: result.status,
                    error: result.error || null,
                    httpStatus: result.httpStatus || null
                };
            })
        );

        results.push(...batchResults);
    }

    logger.info("Free model health checks completed", {
        total: results.length,
        available: results.filter(model => model.available).length,
        unavailable: results.filter(model => !model.available).length
    });

    return results;
}

module.exports = checkFreeModels;
