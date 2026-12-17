
const axios = require("axios");

const PROVIDERS = {
    Gemini: {
        apiKey: "GEMINI_API_KEY",
        url: modelId =>
            `https://generativelanguage.googleapis.com/v1beta/models/${modelId.replace(/^models\//, "")}:generateContent`
    },
    Groq: {
        apiKey: "GROQ_API_KEY",
        url: () => "https://api.groq.com/openai/v1/chat/completions"
    },
    OpenRouter: {
        apiKey: "OPENROUTER_API_KEY",
        url: () => "https://openrouter.ai/api/v1/chat/completions"
    },
};

function getErrorDetails(error) {
    const status = error.response?.status || null;
    const data = error.response?.data;

    let message =
        data?.error?.message ||
        data?.message ||
        error.message ||
        "Unknown provider error";

    if (typeof message !== "string") {
        message = JSON.stringify(message);
    }

    if (error.code) {
        message = `${message} [code: ${error.code}]`;
    }

    if (error.hostname) {
        message = `${message} [hostname: ${error.hostname}]`;
    }

    if (error.cause?.message) {
        message = `${message} [cause: ${error.cause.message}]`;
    }

    let statusType = "provider_error";

    if (status === 401 || status === 403) {
        statusType = "authentication_error";
    } else if (status === 429) {
        statusType = "rate_limited";
    } else if (status >= 500) {
        statusType = "provider_error";
    } else if (
        error.code === "ECONNABORTED" ||
        error.code === "ETIMEDOUT"
    ) {
        statusType = "timeout";
    } else if (!status) {
        statusType = "network_error";
    }

    return {
        available: false,
        status: statusType,
        error: message.slice(0, 500),
        httpStatus: status
    };
}

function validateResponse(provider, data) {
    if (!data || typeof data !== "object") {
        throw new Error("Provider returned an empty or invalid response");
    }

    if (provider === "Gemini") {
        const text = data.candidates?.[0]?.content?.parts
            ?.map(part => part.text || "")
            .join("")
            .trim();

        if (!text) {
            throw new Error("Gemini returned no generated text");
        }

        return true;
    }

    const content = data.choices?.[0]?.message?.content;

    const hasContent =
        typeof content === "string" && content.trim().length > 0;

    const hasToolCalls =
        Array.isArray(data.choices?.[0]?.message?.tool_calls) &&
        data.choices[0].message.tool_calls.length > 0;

    if (!hasContent && !hasToolCalls) {
        throw new Error("Provider returned no valid model response");
    }

    return true;
}

async function checkModelHealth(model) {
    const { provider, id: modelId } = model;

    try {
        const config = PROVIDERS[provider];

        if (!config) {
            throw new Error(`Unknown provider: ${provider}`);
        }

        if (!modelId) {
            throw new Error("Model ID is missing");
        }

        const apiKey = process.env[config.apiKey];

        if (!apiKey) {
            return {
                model: modelId,
                provider,
                available: false,
                status: "configuration_error",
                error: `${config.apiKey} is missing`,
                httpStatus: null
            };
        }

        let response;

        if (provider === "Gemini") {
            response = await axios.post(
                config.url(modelId),
                {
                    contents: [
                        {
                            parts: [{ text: "Reply with OK" }]
                        }
                    ],
                    generationConfig: {
                        maxOutputTokens: 10,
                        temperature: 0
                    }
                },
                {
                    headers: {
                        "x-goog-api-key": apiKey,
                        "Content-Type": "application/json"
                    },
                    timeout: 20000
                }
            );
        } else {
            const headers = {
                Authorization: `Bearer ${apiKey}`,
                "Content-Type": "application/json"
            };

            if (provider === "OpenRouter") {
                headers["HTTP-Referer"] =
                    process.env.FRONTEND_URL ||
                    "https://free-ai-agent-frontend.onrender.com";

                headers["X-OpenRouter-Title"] = "Free AI Agent";
            }

            const requestBody = {
                model: modelId,
                messages: [
                    {
                        role: "user",
                        content: "Reply with OK"
                    }
                ],
                temperature: 0
            };

            if (provider === "Groq") {
                requestBody.max_completion_tokens = 64;

                if (modelId.startsWith("openai/gpt-oss-")) {
                    requestBody.include_reasoning = false;
                    requestBody.reasoning_effort = "low";
                }
            } else {
                requestBody.max_tokens = 10;
            }

            response = await axios.post(
                config.url(modelId),
                requestBody,
                {
                    headers,
                    timeout: 20000
                }
            );

        }

        validateResponse(provider, response.data);

        return {
            model: modelId,
            provider,
            available: true,
            status: "healthy",
            error: null,
            httpStatus: response.status
        };
    } catch (error) {
        const details = getErrorDetails(error);

        return {
            model: modelId,
            provider,
            ...details
        };
    }
}

module.exports = checkModelHealth;
