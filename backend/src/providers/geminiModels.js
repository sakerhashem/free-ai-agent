
const axios = require("axios");

async function getGeminiModels() {
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
        throw new Error("Gemini API key is missing");
    }

    const response = await axios.get(
        "https://generativelanguage.googleapis.com/v1beta/models",
        {
            headers: {
                "x-goog-api-key": apiKey
            }
        }
    );

    const models = response.data.models || [];

    return models
        .filter(model =>
            model.supportedGenerationMethods?.includes("generateContent")
        )
        .map(model => ({
            name: model.name,
            displayName: model.displayName,
            description: model.description,
            // Gemini's ListModels API exposes the input context limit here.
            contextLength: Number.isSafeInteger(model.inputTokenLimit)
                ? model.inputTokenLimit
                : null
        }));
}

module.exports = getGeminiModels;
