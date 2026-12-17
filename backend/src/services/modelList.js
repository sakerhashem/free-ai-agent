
const prisma = require("../database/prismaClient");
const getAllModels = require("./modelDiscovery");
const filterFreeModels = require("./freeModelFilter");

async function getFreeModelsWithStatus() {
    const allModels = await getAllModels();
    const freeModels = filterFreeModels(allModels);

    return Promise.all(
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

            const latestCheck = savedModel?.checks[0];

            return {
                ...model,
                available: latestCheck?.available ?? null,
                status: latestCheck?.status ?? "not_checked",
                error: latestCheck?.error ?? null,
                httpStatus: latestCheck?.httpStatus ?? null,
                checkedAt: latestCheck?.checkedAt ?? null
            };
        })
    );
}

module.exports = getFreeModelsWithStatus;
