
const getAllModels = require("./modelDiscovery");
const filterFreeModels = require("./freeModelFilter");
const checkModelHealth = require("./modelHealthCheck");
const prisma = require("../database/prismaClient");
const { logger } = require("./logger");

const CONCURRENCY_LIMIT = 3;
const HEALTHY_CACHE_DURATION = 30 * 60 * 1000;
const QUOTA_LIMIT_CACHE_DURATION = 12 * 60 * 60 * 1000;
const TRANSIENT_RATE_LIMIT_CACHE_DURATION = 60 * 1000;

async function getRecentChecks(models) {
    try {
        const providers = [...new Set(models.map(model => model.provider))];
        const modelIds = [...new Set(models.map(model => model.id))];

        const savedModels = await prisma.aIModel.findMany({
            where: {
                provider: { in: providers },
                modelId: { in: modelIds }
            },
            include: {
                checks: {
                    orderBy: { checkedAt: "desc" },
                    take: 1
                }
            }
        });

        return new Map(
            savedModels.map(model => [
                `${model.provider}:${model.modelId}`,
                model.checks[0]
            ])
        );
    } catch (error) {
        logger.warn("Could not load previous model health checks", {
            error: error.message
        });

        return new Map();
    }
}

function shouldSkipCheck(model, previousCheck, now) {
    if (!previousCheck) return false;

    const age = now - new Date(previousCheck.checkedAt).getTime();

    if (age < 0) return false;

    if (
        previousCheck.status === "healthy" &&
        age < HEALTHY_CACHE_DURATION
    ) {
        return true;
    }

    const isRateLimit = previousCheck.httpStatus === 429;
    const errorText = String(previousCheck.error || "");
    const isQuotaLimit =
        /quota|resource_exhausted|daily[-_ ]limit|per[-_ ]day|free[-_ ]models[-_ ]per[-_ ]day|insufficient credits|no credits|billing/i.test(errorText);

    if (isRateLimit) {
        const cacheDuration = isQuotaLimit
            ? QUOTA_LIMIT_CACHE_DURATION
            : TRANSIENT_RATE_LIMIT_CACHE_DURATION;

        if (age < cacheDuration) return true;
    }

    return false;
}

async function checkFreeModels() {
    const allModels = await getAllModels();
    const freeModels = filterFreeModels(allModels);

    logger.info("Free model discovery completed", {
        discovered: allModels.length,
        free: freeModels.length,
        providers: [...new Set(allModels.map(model => model.provider))]
    });

    const previousChecks = await getRecentChecks(freeModels);
    const now = Date.now();

    const results = [];
    const modelsToCheck = [];

    for (const model of freeModels) {
        const previousCheck = previousChecks.get(
            `${model.provider}:${model.id}`
        );

        if (shouldSkipCheck(model, previousCheck, now)) {
            logger.info("Skipping recent model health check", {
                provider: model.provider,
                model: model.id,
                status: previousCheck.status,
                httpStatus: previousCheck.httpStatus
            });

            results.push({
                ...model,
                available: previousCheck.available,
                status: previousCheck.status,
                error: previousCheck.error,
                httpStatus: previousCheck.httpStatus,
                healthCheckSkipped: true
            });
        } else {
            modelsToCheck.push(model);
        }
    }

    for (
        let i = 0;
        i < modelsToCheck.length;
        i += CONCURRENCY_LIMIT
    ) {
        const batch = modelsToCheck.slice(i, i + CONCURRENCY_LIMIT);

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
        checked: modelsToCheck.length,
        skipped: results.length - modelsToCheck.length,
        available: results.filter(model => model.available).length,
        unavailable: results.filter(model => !model.available).length
    });

    return results;
}

module.exports = checkFreeModels;
module.exports.shouldSkipCheck = shouldSkipCheck;
module.exports.HEALTHY_CACHE_DURATION = HEALTHY_CACHE_DURATION;
module.exports.QUOTA_LIMIT_CACHE_DURATION = QUOTA_LIMIT_CACHE_DURATION;
module.exports.TRANSIENT_RATE_LIMIT_CACHE_DURATION = TRANSIENT_RATE_LIMIT_CACHE_DURATION;
