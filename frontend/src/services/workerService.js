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
