
const axios = require("axios");

const { getAvailableModels } = require("../services/modelCache");
const selectBestModel = require("./selectBestModel");
const classifyTask = require("./taskClassifier");


// Communicatie met de verschillende AI-providers
async function sendToModel(model, messages) {
    const { provider, id } = model;

    // 1. Gemini
    if (provider === "Gemini") {
        const modelId = id.replace(/^models\//, "");

        const response = await axios.post(
            `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent`,
            {
                contents: messages.map(message => ({
                    role: message.role === "assistant" ? "model" : "user",
                    parts: [{ text: message.content }]
                })),
                generationConfig: {
                    maxOutputTokens: 1000
                }
            },
            {
                headers: {
                    "x-goog-api-key": process.env.GEMINI_API_KEY,
                    "Content-Type": "application/json"
                },
                timeout: 30000
            }
        );

        const content = response.data.candidates?.[0]?.content?.parts
            ?.map(part => part.text || "")
            .join("");

        if (!content || !content.trim()) {
            throw new Error("Gemini returned an empty response");
        }

        return content.trim();
    }

    // 2. Andere providers met OpenAI-compatible API
    const providers = {
        Groq: {
            url: "https://api.groq.com/openai/v1/chat/completions",
            key: process.env.GROQ_API_KEY
        },

        OpenRouter: {
            url: "https://openrouter.ai/api/v1/chat/completions",
            key: process.env.OPENROUTER_API_KEY
        },

        NVIDIA: {
            url: "https://integrate.api.nvidia.com/v1/chat/completions",
            key: process.env.NVIDIA_API_KEY
        }
    };

    const config = providers[provider];

    if (!config) {
        throw new Error(`Unsupported provider: ${provider}`);
    }

    if (!config.key) {
        throw new Error(`API key missing for ${provider}`);
    }

    const response = await axios.post(
        config.url,
        {
            model: id,
            messages: messages.map(message => ({
                role: message.role,
                content: message.content
            })),
            max_tokens: 1000
        },
        {
            headers: {
                Authorization: `Bearer ${config.key}`,
                "Content-Type": "application/json"
            },
            timeout: 30000
        }
    );

    const message = response.data.choices?.[0]?.message;
    const content = message?.content;

    if (typeof content !== "string" || !content.trim()) {
        throw new Error(
            `Empty response from ${provider}: ${JSON.stringify(message)}`
        );
    }

    return content.trim();
}

// Centrale AI-agent
async function askAgent(messages) {
    if (!Array.isArray(messages) || messages.length === 0) {
        throw new Error("Conversation messages are required");
    }

    const validMessages = messages.every(message =>
        message &&
        ["user", "assistant"].includes(message.role) &&
        typeof message.content === "string" &&
        message.content.trim().length > 0
    );

    if (!validMessages) {
        throw new Error("Invalid conversation messages");
    }

    // Beschikbare gratis modellen ophalen
    const models = await getAvailableModels();

    const taskType = classifyTask(messages);

    console.log(`Task classified as: ${taskType}`);

    // Beste model selecteren
    const bestModel = selectBestModel(models, taskType);

    if (!bestModel) {
        throw new Error("No available free model found");
    }

    // Beste model eerst, daarna de andere beschikbare modellen
    const remainingModels = models.filter(
        model =>
            model.provider !== bestModel.provider ||
            model.id !== bestModel.id
    );

    const sortedModels = [
        bestModel,
        ...remainingModels.filter(model => model.available === true)
    ];

    const errors = [];

    // Modellen proberen totdat er een geldig antwoord komt
    for (const model of sortedModels) {
        try {
            console.log(`Trying ${model.provider}: ${model.id}`);

            const answer = await sendToModel(model, messages);

            console.log(
                `Successful response from ${model.provider}: ${model.id}`
            );

            return {
                success: true,
                provider: model.provider,
                model: model.id,
                answer
            };

        } catch (error) {
            const errorMessage =
                error.response?.data?.error?.message ||
                error.message;

            console.error(
                `Model failed (${model.provider}):`,
                errorMessage
            );

            errors.push({
                provider: model.provider,
                model: model.id,
                error: errorMessage
            });
        }
    }

    throw new Error(
        `All available models failed: ${JSON.stringify(errors)}`
    );
}


module.exports = askAgent;
