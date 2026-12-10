
const API_URL = "http://localhost:5000/api";

export async function askAgent(prompt) {
    const response = await fetch(`${API_URL}/agent/ask`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ prompt })
    });

    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.message || "AI Agent request failed");
    }

    return data;
}
