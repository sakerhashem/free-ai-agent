
const prisma = require("../database/prismaClient");
const getAllModels = require("./modelDiscovery");
const filterFreeModels = require("./freeModelFilter");

async function getModelStats() {
    const allModels = await getAllModels();
    const freeModels = filterFreeModels(allModels);

    const latestChecks = await Promise.all(
        freeModels.map(async model => {
            const savedModel = await prisma.aIModel.findUnique({
                where: {
                    provider_modelId: {
                        provider: model.provider,
                        modelId: model.id
                    }
                },
                include: {
                    checks: {
                        orderBy: { checkedAt: "desc" },
                        take: 1
                    }
                }
            });

            return {
                provider: model.provider,
                available: savedModel?.checks[0]?.available ?? null
            };
        })
    );

    const providerStats = {};

    for (const check of latestChecks) {
        if (!providerStats[check.provider]) {
            providerStats[check.provider] = {
                total: 0,
                available: 0,
                unavailable: 0
            };
        }

        providerStats[check.provider].total++;

        if (check.available === true) {
            providerStats[check.provider].available++;
        } else if (check.available === false) {
            providerStats[check.provider].unavailable++;
        }
    }

    return {
        totalModels: freeModels.length,
        availableModels: latestChecks.filter(
            check => check.available === true
        ).length,
        unavailableModels: latestChecks.filter(
            check => check.available === false
        ).length,
        providerCount: Object.keys(providerStats).length,
        providerStats
    };
}

module.exports = getModelStats;
