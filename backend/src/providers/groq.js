
const postProviderRequest = require("../services/providerHttpClient");

async function askGroq(prompt) {
    const apiKey = process.env.GROQ_API_KEY;

    if (!apiKey) {
        throw new Error("Groq API key is missing");
    }

    const data = await postProviderRequest(
        "Groq",
        "https://api.groq.com/openai/v1/chat/completions",
        {
            model: "openai/gpt-oss-20b",
            messages: [{ role: "user", content: prompt }]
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
        throw new Error("Groq returned an empty response");
    }

    return answer;
}

module.exports = askGroq;
