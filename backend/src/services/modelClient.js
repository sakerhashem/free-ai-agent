
const axios = require("axios");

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

    // 2. OpenAI-compatible providers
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

module.exports = sendToModel;
