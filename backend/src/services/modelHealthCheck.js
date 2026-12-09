
const axios = require("axios");

async function checkModelHealth(model) {
    const { provider, id: modelId } = model;

    try {
        let response;

        // GEMINI
        if (provider === "Gemini") {
            response = await axios.post(
                `https://generativelanguage.googleapis.com/v1beta/models/${modelId.replace(/^models\//, "")}:generateContent`,
                {
                    contents: [
                        {
                            parts: [{ text: "Reply with OK" }]
                        }
                    ],
                    generationConfig: {
                        maxOutputTokens: 5
                    }
                },
                {
                    headers: {
                        "x-goog-api-key": process.env.GEMINI_API_KEY,
                        "Content-Type": "application/json"
                    },
                    timeout: 15000
                }
            );
        }

        // GROQ
        else if (provider === "Groq") {
            response = await axios.post(
                "https://api.groq.com/openai/v1/chat/completions",
                {
                    model: modelId,
                    messages: [
                        { role: "user", content: "Reply with OK" }
                    ],
                    max_tokens: 5
                },
                {
                    headers: {
                        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
                        "Content-Type": "application/json"
                    },
                    timeout: 15000
                }
            );
        }

        // OPENROUTER
        else if (provider === "OpenRouter") {
            response = await axios.post(
                "https://openrouter.ai/api/v1/chat/completions",
                {
                    model: modelId,
                    messages: [
                        { role: "user", content: "Reply with OK" }
                    ],
                    max_tokens: 5
                },
                {
                    headers: {
                        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
                        "Content-Type": "application/json"
                    },
                    timeout: 15000
                }
            );
        }

        // NVIDIA
        else if (provider === "NVIDIA") {
            response = await axios.post(
                "https://integrate.api.nvidia.com/v1/chat/completions",
                {
                    model: modelId,
                    messages: [
                        { role: "user", content: "Reply with OK" }
                    ],
                    max_tokens: 5
                },
                {
                    headers: {
                        Authorization: `Bearer ${process.env.NVIDIA_API_KEY}`,
                        "Content-Type": "application/json"
                    },
                    timeout: 15000
                }
            );
        }

        else {
            throw new Error(`Unknown provider: ${provider}`);
        }

        return {
            model: modelId,
            provider,
            available: true,
            status: "healthy"
        };

    } catch (error) {
        return {
            model: modelId,
            provider,
            available: false,
            status: "unavailable",
            error: error.response?.data?.error?.message ||
                JSON.stringify(error.response?.data) ||
                error.message,

            httpStatus: error.response?.status || null
        };
    }
}

module.exports = checkModelHealth;
