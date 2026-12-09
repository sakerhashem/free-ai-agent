
const axios = require("axios");

async function askGroq(prompt) {
    const apiKey = process.env.GROQ_API_KEY;

    if (!apiKey) {
        throw new Error("Groq API key is missing");
    }

    const response = await axios.post(
        "https://api.groq.com/openai/v1/chat/completions",
        {
            model: "openai/gpt-oss-20b",
            messages: [
                {
                    role: "user",
                    content: prompt
                }
            ]
        },
        {
            headers: {
                Authorization: `Bearer ${apiKey}`,
                "Content-Type": "application/json"
            }
        }
    );

    return response.data.choices[0].message.content;
}

module.exports = askGroq;
