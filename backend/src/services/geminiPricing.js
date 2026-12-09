
const FREE_GEMINI_MODELS = new Set([
    "gemini-3.8-flash",
    "gemini-3.1-flash-lite"
]);

function getGeminiPricingStatus(model) {
    const modelId = (model.id || model.name || "")
        .replace(/^models\//, "");

    if (FREE_GEMINI_MODELS.has(modelId)) {
        return "free";
    }

    return "unknown";
}

module.exports = getGeminiPricingStatus;
