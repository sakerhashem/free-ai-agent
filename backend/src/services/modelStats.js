
const prisma = require("../database/prismaClient");

async function getModelStats() {
    const totalModels = await prisma.aIModel.count();

    const latestChecks = await prisma.modelCheck.findMany({
        distinct: ["aiModelId"],
        orderBy: {
            checkedAt: "desc"
        },
        include: {
            aiModel: {
                select: {
                    provider: true
                }
            }
        }
    });

    const availableModels = latestChecks.filter(
        check => check.available === true
    ).length;

    const unavailableModels = latestChecks.filter(
        check => check.available === false
    ).length;

    const providerStats = {};

    for (const check of latestChecks) {
        const provider = check.aiModel.provider;

        if (!providerStats[provider]) {
            providerStats[provider] = {
                total: 0,
                available: 0,
                unavailable: 0
            };
        }

        providerStats[provider].total++;

        if (check.available) {
            providerStats[provider].available++;
        } else {
            providerStats[provider].unavailable++;
        }
    }

    return {
        totalModels,
        availableModels,
        unavailableModels,
        providerCount: Object.keys(providerStats).length,
        providerStats
    };
}

module.exports = getModelStats;
