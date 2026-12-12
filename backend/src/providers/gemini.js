
const postProviderRequest = require("../services/providerHttpClient");

async function askGemini(prompt) {
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
        throw new Error("Gemini API key is missing");
    }

    const data = await postProviderRequest(
        "Gemini",
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
        {
            contents: [
                {
                    parts: [{ text: prompt }]
                }
            ]
        },
        {
            headers: {
                "x-goog-api-key": apiKey,
                "Content-Type": "application/json"
            }
        }
    );

    const answer = data.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!answer) {
        throw new Error("Gemini returned an empty response");
    }

    return answer;
}

module.exports = askGemini;
