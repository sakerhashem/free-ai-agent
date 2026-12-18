const API_URL = `${import.meta.env?.VITE_API_URL || "http://localhost:5000"}/api`;

export async function getWorkerStatus() {
    const response = await fetch(`${API_URL}/worker/status`, { credentials: "include" });
    let data = {};
    try {
        data = await response.json();
    } catch {
        // Keep a stable error when the API does not return JSON.
    }
    if (!response.ok || data.success === false) {
        throw new Error(data.message || "Worker status is temporarily unavailable.");
    }
    return data.worker;
}

export async function getWorkerReadiness() {
    const response = await fetch(`${API_URL}/worker/readiness`, { credentials: "include" });
    let data = {};
    try {
        data = await response.json();
    } catch {
        // Keep a stable error when the API does not return JSON.
    }
    if (!response.ok && response.status !== 503) {
        throw new Error(data.message || "Worker readiness is temporarily unavailable.");
    }
    if (response.status === 503 && data.readiness) return data.readiness;
    if (!response.ok || data.success === false) {
        throw new Error(data.message || "Worker readiness is temporarily unavailable.");
    }
    return data.readiness;
}
