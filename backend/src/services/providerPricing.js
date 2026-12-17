
const getGeminiPricingStatus = require("./geminiPricing");
const getGroqPricingStatus = require("./groqPricing");

function getProviderPricingStatus(model) {
    if (model.provider === "OpenRouter") {
        return model.pricingStatus;
    }

    if (model.provider === "Gemini") {
        return getGeminiPricingStatus(model);
    }

    if (model.provider === "Groq") {
        return getGroqPricingStatus(model);
    }

    return "unknown";
}

module.exports = getProviderPricingStatus;
