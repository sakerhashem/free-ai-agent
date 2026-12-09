
const axios = require("axios");

async function askGemini(prompt) {
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
        throw new Error("Gemini API key is missing");
    }

    const response = await axios.post(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent`,
        {
            contents: [
                {
                    parts: [
                        {
                            text: prompt
                        }
                    ]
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

    return response.data.candidates[0].content.parts[0].text;
}

module.exports = askGemini;
