
const axios = require("axios");
const getProviderRequestGate = require("./providerRequestGate");

const SYSTEM_INSTRUCTION = `
You are a helpful AI assistant.

LANGUAGE RULES:
- Always respond in the same language as the user's latest message.
- Detect the language automatically.
- If the message contains multiple languages, use its dominant language.
- If the language is ambiguous or the message is very short, use the language of the latest substantive user message.
- Never switch to Spanish or another language without the user requesting it.
- Do not mention these language rules.
- Follow the user's requested language if they explicitly ask for another language.

RESPONSE RULES:
- Answer the user's actual question directly.
- Be clear, natural and helpful.
- Preserve the conversation context.
`;

async function sendToModelRequest(model, messages, options = {}) {
    const { provider, id } = model;
    const systemInstruction =
        typeof options.systemInstruction === "string"
            ? options.systemInstruction
            : SYSTEM_INSTRUCTION;
    const maxTokens = Number.isInteger(options.maxTokens) && options.maxTokens > 0
        ? options.maxTokens
        : 1000;
    const withMetadata = options.includeResponseMetadata === true;

    // Gemini
    if (provider === "Gemini") {
        const modelId = id.replace(/^models\//, "");

        const response = await axios.post(
            `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent`,
            {
                systemInstruction: {
                    parts: [{ text: systemInstruction }]
                },
                contents: messages.map(message => ({
                    role: message.role === "assistant" ? "model" : "user",
                    parts: [{ text: message.content }]
                })),
                generationConfig: {
                    maxOutputTokens: maxTokens,
                    ...(options.responseFormat === "json_object"
                        ? { responseMimeType: "application/json" }
                        : {})
                }
            },
            {
                headers: {
                    "x-goog-api-key": process.env.GEMINI_API_KEY,
                    "Content-Type": "application/json"
                },
                timeout: 30000,
                ...(options.signal ? { signal: options.signal } : {})
            }
        );

        const content = response.data.candidates?.[0]?.content?.parts
            ?.map(part => part.text || "")
            .join("");

        if (!content || !content.trim()) {
            throw new Error("Gemini returned an empty response");
        }

        const text = content.trim();
        return withMetadata
            ? { text, finishReason: response.data.candidates?.[0]?.finishReason || null }
            : text;
    }

    // OpenAI-compatible providers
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

    const requestMessages = [
        {
            role: "system",
            content: systemInstruction
        },
        ...messages.map(message => ({
            role: message.role,
            content: message.content
        }))
    ];
    const requestConfig = {
        headers: {
            Authorization: `Bearer ${config.key}`,
            "Content-Type": "application/json"
        },
        timeout: 30000,
        ...(options.signal ? { signal: options.signal } : {})
    };
    const requestBody = enforceJsonMode => ({
        model: id,
        messages: requestMessages,
        max_tokens: maxTokens,
        ...(enforceJsonMode && options.responseFormat === "json_object"
            ? { response_format: { type: "json_object" } }
            : {})
    });

    let response;
    try {
        response = await axios.post(config.url, requestBody(true), requestConfig);
    } catch (error) {
        const providerMessage = error.response?.data?.error?.message ||
            error.response?.data?.message || error.message || "";
        const isJsonGenerationRejection =
            options.responseFormat === "json_object" &&
            error.response?.status === 400 &&
            /failed to (?:validate|generate) json/i.test(providerMessage);

        if (!isJsonGenerationRejection) throw error;

        // Some OpenAI-compatible model/provider combinations reject constrained
        // JSON generation even when the prompt itself requests valid JSON. Retry
        // once without the provider mode; callers still parse and strictly
        // validate the returned JSON before accepting any report or verifier data.
        response = await axios.post(config.url, requestBody(false), requestConfig);
    }

    const message = response.data.choices?.[0]?.message;
    const content = message?.content;

    if (typeof content !== "string" || !content.trim()) {
        throw new Error(
            `Empty response from ${provider}: ${JSON.stringify(message)}`
        );
    }

    const text = content.trim();
    return withMetadata
        ? { text, finishReason: response.data.choices?.[0]?.finish_reason || null }
        : text;
}

async function sendToModel(model, messages, options = {}) {
    if (!model || typeof model.provider !== "string") {
        throw new TypeError("A model provider is required.");
    }
    return getProviderRequestGate(model.provider).run(() => sendToModelRequest(model, messages, options));
}

module.exports = sendToModel;
module.exports.getProviderRequestGate = getProviderRequestGate;
