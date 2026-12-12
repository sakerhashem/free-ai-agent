
const getGeminiModels = require("../providers/geminiModels");
const getGroqModels = require("../providers/groqModels");
const getOpenRouterModels = require("../providers/openrouterModels");
const getNvidiaModels = require("../providers/nvidiaModels");
const getProviderPricingStatus = require("./providerPricing");
const { logger } = require("./logger");


function getPricingStatus(pricing) {
    if (
        !pricing ||
        pricing.prompt === undefined ||
        pricing.completion === undefined
    ) {
        return "unknown";
    }

    const promptPrice = Number(pricing.prompt);
    const completionPrice = Number(pricing.completion);

    if (
        !Number.isFinite(promptPrice) ||
        !Number.isFinite(completionPrice)
    ) {
        return "unknown";
    }

    if (promptPrice === 0 && completionPrice === 0) {
        return "free";
    }

    return "paid";
}


async function getAllModels() {
    const providers = [
        {
            name: "Gemini",
            getModels: getGeminiModels
        },
        {
            name: "Groq",
            getModels: getGroqModels
        },
        {
            name: "OpenRouter",
            getModels: getOpenRouterModels
        },
        {
            name: "NVIDIA",
            getModels: getNvidiaModels
        }
    ];

    const results = await Promise.allSettled(
        providers.map(provider => provider.getModels())
    );

    const allModels = [];

    
    results.forEach((result, index) => {
        const providerName = providers[index].name;

        if (result.status === "fulfilled") {
            result.value.forEach(model => {
                const normalizedModel = {
                    provider: providerName,
                    id: model.id || model.name,
                    name: model.displayName || model.name || model.id,
                    description: model.description || null,
                    contextLength: model.contextLength ||
                        model.contextWindow || null,
                    pricing: model.pricing || null,
                    pricingStatus: getPricingStatus(model.pricing)
                };

                allModels.push({
                    ...normalizedModel,
                    pricingStatus: getProviderPricingStatus(normalizedModel)
                });
            });
        } else {
            logger.error("Provider model discovery failed", {
                provider: providerName,
                error: result.reason
            });
        }
    });


    return allModels;
}

module.exports = getAllModels;
