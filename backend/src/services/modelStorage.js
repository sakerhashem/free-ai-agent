
const prisma = require("../database/prismaClient");

async function saveModels(models) {
    if (!Array.isArray(models)) {
        throw new Error("Models must be an array");
    }

    const savedModels = [];

    for (const model of models) {
        const savedModel = await prisma.aIModel.upsert({
            where: {
                provider_modelId: {
                    provider: model.provider,
                    modelId: model.id
                }
            },
            update: {
                name: model.name,
                description: model.description,
                contextLength: model.contextLength,
                pricing: model.pricing ?? undefined,
                pricingStatus: model.pricingStatus
            },
            create: {
                provider: model.provider,
                modelId: model.id,
                name: model.name,
                description: model.description,
                contextLength: model.contextLength,
                pricing: model.pricing ?? undefined,
                pricingStatus: model.pricingStatus
            }
        });

        if (!model.healthCheckSkipped) {
            await prisma.modelCheck.create({
                data: {
                    aiModelId: savedModel.id,
                    available: model.available,
                    status: model.status,
                    error: model.error,
                    httpStatus: model.httpStatus
                }
            });
        }

        savedModels.push(savedModel);
    }

    return savedModels;
}

module.exports = saveModels;
