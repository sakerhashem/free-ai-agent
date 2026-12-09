
const API_URL = "http://localhost:5000/api";

export async function getModelStats() {
    const response = await fetch(`${API_URL}/models/stats`);

    if (!response.ok) {
        throw new Error("Failed to fetch model statistics");
    }

    const data = await response.json();

    return data.stats;
}

export async function refreshModels() {
    const response = await fetch(`${API_URL}/models/refresh`, {
        method: "POST"
    });

    if (!response.ok) {
        throw new Error("Failed to refresh models");
    }

    return await response.json();
}
