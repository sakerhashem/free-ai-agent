
const axios = require("axios");

async function getNvidiaModels() {
    const apiKey = process.env.NVIDIA_API_KEY;

    if (!apiKey) {
        throw new Error("NVIDIA API key is missing");
    }

    const response = await axios.get(
        "https://integrate.api.nvidia.com/v1/models",
        {
            headers: {
                Authorization: `Bearer ${apiKey}`
            }
        }
    );

    const models = response.data.data || [];

    return models.map(model => ({
        id: model.id,
        name: model.id,
        ownedBy: model.owned_by,
        created: model.created
    }));
}

module.exports = getNvidiaModels;
