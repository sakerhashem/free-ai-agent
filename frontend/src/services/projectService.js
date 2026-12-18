const API_URL = `${import.meta.env?.VITE_API_URL || "http://localhost:5000"}/api`;

async function request(path, options = {}) {
    const response = await fetch(`${API_URL}${path}`, { credentials: "include", ...options });
    let data = {};
    try { data = await response.json(); } catch { /* use fallback */ }
    if (!response.ok) throw new Error(data.message || "Project request failed.");
    return data;
}

export async function getProjectSession() {
    try { return (await request("/projects/session")).authenticated === true; }
    catch { return false; }
}
export async function unlockProjects(token) {
    return request("/projects/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
}
export async function lockProjects() { return request("/projects/session", { method: "DELETE" }); }
export async function getProjects() { return (await request("/projects?limit=100")).projects || []; }
export async function getProject(id) { return (await request(`/projects/${encodeURIComponent(id)}`)).project; }
export async function createProject(payload) { return (await request("/projects", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })).project; }
export async function updateProject(id, payload) { return (await request(`/projects/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })).project; }
export async function deleteProject(id) { return request(`/projects/${encodeURIComponent(id)}`, { method: "DELETE" }); }
export async function addProjectMemory(id, payload) { return request(`/projects/${encodeURIComponent(id)}/memories`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }); }
export async function deleteProjectMemory(id, memoryId) { return request(`/projects/${encodeURIComponent(id)}/memories/${encodeURIComponent(memoryId)}`, { method: "DELETE" }); }
