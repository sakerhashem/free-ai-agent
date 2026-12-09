
const axios = require("axios");

async function getOpenRouterModels() {
    const apiKey = process.env.OPENROUTER_API_KEY;

    if (!apiKey) {
        throw new Error("OpenRouter API key is missing");
    }

    const response = await axios.get(
        "https://openrouter.ai/api/v1/models",
        {
            headers: {
                Authorization: `Bearer ${apiKey}`
            }
        }
    );

    const models = response.data.data || [];

    return models.map(model => ({
        id: model.id,
        name: model.name,
        contextLength: model.context_length,
        pricing: model.pricing,
        description: model.description
    }));
}

module.exports = getOpenRouterModels;
