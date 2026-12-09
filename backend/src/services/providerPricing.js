
const getGeminiPricingStatus = require("./geminiPricing");
const getGroqPricingStatus = require("./groqPricing");
const getNvidiaPricingStatus = require("./nvidiaPricing");

function getProviderPricingStatus(model) {
    // OpenRouter heeft expliciete prijsinformatie
    if (model.provider === "OpenRouter") {
        return model.pricingStatus;
    }

    
    if (model.provider === "Gemini") {
        return getGeminiPricingStatus(model);
    }

    if (model.provider === "Groq") {
        return getGroqPricingStatus(model);
    }

    if (model.provider === "NVIDIA") {
        return getNvidiaPricingStatus(model);
    }

    return "unknown";
}

module.exports = getProviderPricingStatus;
