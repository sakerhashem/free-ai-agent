const API_URL = `${import.meta.env?.VITE_API_URL || "http://localhost:5000"}/api`;
const apiFetch = (url, options = {}) => fetch(url, { credentials: "include", ...options });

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
    const response = await apiFetch(`${API_URL}/tasks?limit=100`);
    const data = await readResponse(response, "Failed to fetch tasks.");
    return data.tasks || [];
}

export async function getTask(id) {
    const response = await apiFetch(`${API_URL}/tasks/${encodeURIComponent(id)}`);

    // HTTP 409 is returned by the backend when a completed task has an
    // integrity failure. The response still contains a usable task object
    // that the frontend should display with the integrity warning.
    if (response.status === 409) {
        let data = {};
        try {
            data = await response.json();
        } catch {
            // Fall through to the normal error path below.
        }
        if (data && data.task) {
            return data.task;
        }
        throw new Error("Failed to fetch task details.");
    }

    const data = await readResponse(response, "Failed to fetch task details.");
    return data.task;
}

export async function getOpenHandsStatus() {
    const response = await apiFetch(`${API_URL}/openhands/status`);
    const data = await readResponse(response, "Failed to fetch OpenHands runtime status.");
    return data.openHands;
}

export async function createTask({ title, description, priority, projectId = null, autoRun = false, requiresApproval = false, scheduledAt = null }) {
    const response = await apiFetch(`${API_URL}/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, description, priority, autoRun, requiresApproval, scheduledAt, ...(projectId ? { projectId } : {}) })
    });
    const data = await readResponse(response, "Failed to create task.");
    return data.task;
}

async function readTaskAction(response, fallbackMessage) {
    let data = {};
    try { data = (await response.json()) || {}; } catch { /* Use the fallback message. */ }
    if (!response.ok && !data.task) throw new Error(data.message || fallbackMessage);
    return { task: data.task || null, message: data.message || "", success: response.ok && data.success !== false };
}

export async function uploadTaskAttachment(id, file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    const contentBase64 = btoa(binary);
    const response = await apiFetch(`${API_URL}/tasks/${encodeURIComponent(id)}/attachments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: file.name, contentBase64, contentType: file.type || "application/octet-stream" })
    });
    const data = await readResponse(response, "Failed to upload task attachment.");
    return data.task;
}

export async function attachProjectDocuments(id, documentIds) {
    const response = await apiFetch(`${API_URL}/tasks/${encodeURIComponent(id)}/project-documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ documentIds })
    });
    const data = await readResponse(response, "Failed to attach project documents.");
    return data.task;
}

export async function planTask(id) {
    const response = await apiFetch(`${API_URL}/tasks/${encodeURIComponent(id)}/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" }
    });
    return readTaskAction(response, "Failed to create task plan.");
}

export async function executeTask(id) {
    const response = await apiFetch(`${API_URL}/tasks/${encodeURIComponent(id)}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" }
    });
    return readTaskAction(response, "Failed to execute task.");
}

export async function approveTask(id) {
    const response = await apiFetch(`${API_URL}/tasks/${encodeURIComponent(id)}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" }
    });
    const data = await readTaskAction(response, "Failed to approve task.");
    if (!data.success) throw new Error(data.message || "Task approval failed.");
    return data.task;
}

export async function requireStepApproval(taskId, stepNumber) {
    const response = await apiFetch(`${API_URL}/tasks/${encodeURIComponent(taskId)}/steps/${encodeURIComponent(stepNumber)}/require-approval`, {
        method: "POST",
        headers: { "Content-Type": "application/json" }
    });
    const data = await readTaskAction(response, "Failed to require step approval.");
    if (!data.success) throw new Error(data.message || "Could not require step approval.");
    return data.task;
}

export async function approveTaskStep(taskId, stepNumber) {
    const response = await apiFetch(`${API_URL}/tasks/${encodeURIComponent(taskId)}/steps/${encodeURIComponent(stepNumber)}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" }
    });
    const data = await readTaskAction(response, "Failed to approve task step.");
    if (!data.success) throw new Error(data.message || "Step approval failed.");
    return data.task;
}

export async function retryTask(id) {
    const response = await apiFetch(`${API_URL}/tasks/${encodeURIComponent(id)}/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" }
    });
    const data = await readResponse(response, "Failed to retry task.");
    return data.task;
}

export async function updateTask(id, { title, description, priority, projectId, autoRun, requiresApproval }) {
    const response = await apiFetch(`${API_URL}/tasks/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, description, priority, ...(projectId !== undefined ? { projectId } : {}), ...(autoRun !== undefined ? { autoRun } : {}), ...(requiresApproval !== undefined ? { requiresApproval } : {}) })
    });
    const data = await readResponse(response, "Failed to update task.");
    return data.task;
}

export async function deleteTask(id) {
    const response = await apiFetch(`${API_URL}/tasks/${encodeURIComponent(id)}`, {
        method: "DELETE"
    });
    const data = await readResponse(response, "Failed to delete task.");
    return data.task;
}

export async function cancelTask(id) {
    const response = await apiFetch(`${API_URL}/tasks/${encodeURIComponent(id)}/cancel`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" }
    });
    const data = await readResponse(response, "Failed to cancel task.");
    return data.task;
}