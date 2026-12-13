
const API_URL = `${import.meta.env.VITE_API_URL || "http://localhost:5000"}/api`;

export async function askAgent(messages) {
    const response = await fetch(`${API_URL}/agent/ask`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ messages })
    });

    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.message || "AI Agent request failed");
    }

    return data;
}
