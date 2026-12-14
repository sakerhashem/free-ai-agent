const API_URL = `${import.meta.env.VITE_API_URL || "http://localhost:5000"}/api`;

async function readResponse(response, fallbackMessage) {
    let data = {};
    try {
        data = await response.json();
    } catch {
        // Use the endpoint fallback when the server does not return JSON.
    }

    if (!response.ok) {
        throw new Error(data.message || fallbackMessage);
    }

    return data;
}

export async function getTasks() {
    const response = await fetch(`${API_URL}/tasks?limit=100`);
    const data = await readResponse(response, "Failed to fetch tasks.");
    return data.tasks || [];
}

export async function getTask(id) {
    const response = await fetch(`${API_URL}/tasks/${encodeURIComponent(id)}`);
    const data = await readResponse(response, "Failed to fetch task details.");
    return data.task;
}

export async function createTask({ title, description, priority }) {
    const response = await fetch(`${API_URL}/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, description, priority })
    });
    const data = await readResponse(response, "Failed to create task.");
    return data.task;
}

export async function retryTask(id) {
    const response = await fetch(`${API_URL}/tasks/${encodeURIComponent(id)}/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" }
    });
    const data = await readResponse(response, "Failed to retry task.");
    return data.task;
}

export async function updateTask(id, { title, description, priority }) {
    const response = await fetch(`${API_URL}/tasks/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, description, priority })
    });
    const data = await readResponse(response, "Failed to update task.");
    return data.task;
}

export async function deleteTask(id) {
    const response = await fetch(`${API_URL}/tasks/${encodeURIComponent(id)}`, {
        method: "DELETE"
    });
    const data = await readResponse(response, "Failed to delete task.");
    return data.task;
}

export async function cancelTask(id) {
    const response = await fetch(`${API_URL}/tasks/${encodeURIComponent(id)}/cancel`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" }
    });
    const data = await readResponse(response, "Failed to cancel task.");
    return data.task;
}
