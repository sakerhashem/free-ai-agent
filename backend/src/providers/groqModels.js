
const axios = require("axios");

async function getGroqModels() {
    const apiKey = process.env.GROQ_API_KEY;

    if (!apiKey) {
        throw new Error("Groq API key is missing");
    }

    const response = await axios.get(
        "https://api.groq.com/openai/v1/models",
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
        contextWindow: model.context_window,
        ownedBy: model.owned_by
    }));
}

module.exports = getGroqModels;
