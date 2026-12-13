
const API_URL = `${import.meta.env.VITE_API_URL || "http://localhost:5000"}/api`;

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

export async function getModels() {
    const response = await fetch(`${API_URL}/models/free`);

    if (!response.ok) {
        throw new Error("Failed to fetch models");
    }

    const data = await response.json();

    return data.models;
}

export async function getBenchmarkHistory() {
    const response = await fetch(`${API_URL}/benchmarks/history`);

    if (!response.ok) {
        throw new Error("Failed to fetch benchmark history");
    }

    const data = await response.json();
    return data.history || [];
}

export async function getBenchmarkTrends() {
    const response = await fetch(`${API_URL}/benchmarks/trends`);

    if (!response.ok) {
        throw new Error("Failed to fetch benchmark trends");
    }

    const data = await response.json();
    return data.trends || [];
}

export async function runBenchmark() {
    const response = await fetch(`${API_URL}/benchmarks/run`, {
        method: "POST"
    });

    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.message || "Failed to run benchmark");
    }

    return data;
}
