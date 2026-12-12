
const postProviderRequest = require("../services/providerHttpClient");

async function askOpenRouter(prompt) {
    const apiKey = process.env.OPENROUTER_API_KEY;

    if (!apiKey) {
        throw new Error("OpenRouter API key is missing");
    }

    const data = await postProviderRequest(
        "OpenRouter",
        "https://openrouter.ai/api/v1/chat/completions",
        {
            model: "openrouter/free",
            messages: [{ role: "user", content: prompt }]
        },
        {
            headers: {
                Authorization: `Bearer ${apiKey}`,
                "Content-Type": "application/json",
                "HTTP-Referer": "http://localhost:5000",
                "X-Title": "Free AI Agent"
            }
        }
    );

    const answer = data.choices?.[0]?.message?.content;

    if (!answer) {
        throw new Error("OpenRouter returned an empty response");
    }

    return answer;
}

module.exports = askOpenRouter;
