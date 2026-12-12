
const postProviderRequest = require("../services/providerHttpClient");

async function askNvidia(prompt) {
    const apiKey = process.env.NVIDIA_API_KEY;

    if (!apiKey) {
        throw new Error("NVIDIA API key is missing");
    }

    const data = await postProviderRequest(
        "NVIDIA",
        "https://integrate.api.nvidia.com/v1/chat/completions",
        {
            model: "nvidia/nemotron-3.5-bolt-e4b",
            messages: [{ role: "user", content: prompt }],
            temperature: 0.7,
            max_tokens: 1024
        },
        {
            headers: {
                Authorization: `Bearer ${apiKey}`,
                "Content-Type": "application/json"
            }
        }
    );

    const answer = data.choices?.[0]?.message?.content;

    if (!answer) {
        throw new Error("NVIDIA returned an empty response");
    }

    return answer;
}

module.exports = askNvidia;
