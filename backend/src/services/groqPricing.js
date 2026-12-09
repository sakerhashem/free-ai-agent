
const FREE_GROQ_MODELS = new Set([
    "openai/gpt-oss-20b",
    "openai/gpt-oss-120b"
]);

function getGroqPricingStatus(model) {
    const modelId = model.id || model.name || "";

    if (FREE_GROQ_MODELS.has(modelId)) {
        return "free";
    }

    return "unknown";
}

module.exports = getGroqPricingStatus;
