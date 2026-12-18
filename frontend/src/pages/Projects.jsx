import { useCallback, useEffect, useState } from "react";
import { addProjectDocument, addProjectMemory, createProject, deleteProject, deleteProjectDocument, deleteProjectMemory, getProject, getProjectDocument, getProjectSession, getProjects, lockProjects, unlockProjects, updateProject } from "../services/projectService";

function Projects() {
    const [authenticated, setAuthenticated] = useState(false);
    const [checking, setChecking] = useState(true);
    const [token, setToken] = useState("");
    const [projects, setProjects] = useState([]);
    const [selectedId, setSelectedId] = useState("");
    const [selected, setSelected] = useState(null);
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [memory, setMemory] = useState("");
    const [memoryType, setMemoryType] = useState("note");
    const [documentFile, setDocumentFile] = useState(null);
    const [previewDocument, setPreviewDocument] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const loadProjects = useCallback(async (preferredId = "") => {
        const items = await getProjects();
        setProjects(items);
        const nextId = items.some(item => item.id === preferredId) ? preferredId : (items[0]?.id || "");
        setSelectedId(nextId);
        setSelected(nextId ? await getProject(nextId) : null);
    }, []);

    useEffect(() => {
        let active = true;
        getProjectSession().then(async valid => {
            if (!active) return;
            setAuthenticated(valid);
            if (valid) await loadProjects("");
        }).catch(() => {}).finally(() => { if (active) setChecking(false); });
        return () => { active = false; };
    }, [loadProjects]);

    async function handleUnlock(event) {
        event.preventDefault(); setBusy(true); setError("");
        try { await unlockProjects(token); setToken(""); setAuthenticated(true); await loadProjects(""); }
        catch (e) { setError(e.message); } finally { setBusy(false); }
    }
    async function handleCreate(event) {
        event.preventDefault(); setBusy(true); setError("");
        try { const project = await createProject({ name, description }); setName(""); setDescription(""); await loadProjects(project.id); }
        catch (e) { setError(e.message); } finally { setBusy(false); }
    }
    async function handleSaveMemory(event) {
        event.preventDefault(); if (!selectedId) return;
        setBusy(true); setError("");
        try { await addProjectMemory(selectedId, { type: memoryType, content: memory }); setMemory(""); await loadProjects(selectedId); }
        catch (e) { setError(e.message); } finally { setBusy(false); }
    }
    async function handleUploadDocument(event) {
        event.preventDefault(); if (!selectedId || !documentFile) return;
        setBusy(true); setError("");
        try { await addProjectDocument(selectedId, documentFile); setDocumentFile(null); event.target.reset(); await loadProjects(selectedId); }
        catch (e) { setError(e.message); } finally { setBusy(false); }
    }
    async function handlePreviewDocument(documentId) {
        setError("");
        try { setPreviewDocument(await getProjectDocument(selectedId, documentId)); }
        catch (e) { setError(e.message); }
    }
    async function handleDeleteDocument(documentId) {
        if (!window.confirm("Delete this project document?")) return;
        setBusy(true); setError("");
        try { await deleteProjectDocument(selectedId, documentId); if (previewDocument?.id === documentId) setPreviewDocument(null); await loadProjects(selectedId); }
        catch (e) { setError(e.message); } finally { setBusy(false); }
    }
    async function handleRename() {
        if (!selected) return;
        const nextName = window.prompt("Project name", selected.name);
        if (nextName === null) return;
        setBusy(true); setError("");
        try { await updateProject(selected.id, { name: nextName }); await loadProjects(selected.id); }
        catch (e) { setError(e.message); } finally { setBusy(false); }
    }
    async function handleDelete() {
        if (!selected || !window.confirm(`Delete project “${selected.name}”? Its memories will be deleted and linked tasks detached.`)) return;
        setBusy(true); setError("");
        try { await deleteProject(selected.id); await loadProjects(""); }
        catch (e) { setError(e.message); } finally { setBusy(false); }
    }
    async function handleRemoveMemory(memoryId) {
        if (!selectedId || !window.confirm("Delete this saved memory?")) return;
        setBusy(true); setError("");
        try { await deleteProjectMemory(selectedId, memoryId); await loadProjects(selectedId); }
        catch (e) { setError(e.message); } finally { setBusy(false); }
    }
    async function handleLock() {
        await lockProjects(); setAuthenticated(false); setProjects([]); setSelected(null); setSelectedId(""); setPreviewDocument(null);
    }

    return <main className="projects-page">
        <header className="tasks-header">
            <div><p className="tasks-eyebrow">PERSISTENT WORKSPACES</p><h1>Projects</h1><p>Keep related tasks, decisions and reference information together.</p></div>
            {authenticated && <button className="refresh-button" type="button" onClick={handleLock}>Lock workspace</button>}
        </header>
        {error && <p className="error-message" role="alert">{error}</p>}
        {checking ? <p className="tasks-empty">Checking project access…</p> : !authenticated ? <section className="tasks-panel project-unlock">
            <h2>Unlock project workspaces</h2>
            <p>Your project key is exchanged for a short-lived, HttpOnly session cookie. It is not saved in browser storage.</p>
            <form className="task-form" onSubmit={handleUnlock}>
                <label htmlFor="project-token">Project access token</label>
                <input id="project-token" type="password" autoComplete="off" value={token} onChange={e => setToken(e.target.value)} required />
                <button className="task-submit-button" type="submit" disabled={busy}>{busy ? "Unlocking…" : "Unlock projects"}</button>
            </form>
        </section> : <div className="projects-layout">
            <section className="tasks-panel">
                <div className="tasks-panel-heading"><div><h2>Your projects</h2><p>{projects.length} workspaces</p></div></div>
                {projects.length === 0 ? <p className="tasks-empty">No projects yet. Create your first workspace.</p> :
                    <div className="project-list">{projects.map(project => <button type="button" key={project.id} className={`project-list-item ${selectedId === project.id ? "selected" : ""}`} onClick={() => { setSelectedId(project.id); setPreviewDocument(null); getProject(project.id).then(setSelected).catch(e => setError(e.message)); }}>
                        <strong>{project.name}</strong><span>{project._count?.tasks || 0} tasks · {project._count?.memories || 0} memories · {project._count?.documents || 0} documents</span>
                    </button>)}</div>}
                <form className="task-form project-create-form" onSubmit={handleCreate}>
                    <h3>Create project</h3><label htmlFor="project-name">Name</label><input id="project-name" value={name} onChange={e => setName(e.target.value)} maxLength={120} required />
                    <label htmlFor="project-description">Description</label><textarea id="project-description" value={description} onChange={e => setDescription(e.target.value)} maxLength={4000} rows={3} />
                    <button className="task-submit-button" type="submit" disabled={busy}>{busy ? "Saving…" : "Create project"}</button>
                </form>
            </section>
            <section className="tasks-panel project-detail-panel">
                {!selected ? <p className="tasks-empty">Select a project to view its workspace.</p> : <>
                    <div className="tasks-panel-heading"><div><h2>{selected.name}</h2><p>{selected.description || "No project description."}</p></div>
                        <div className="project-heading-actions"><button className="tasks-text-button" type="button" onClick={handleRename} disabled={busy}>Rename</button><button className="tasks-text-button project-delete-button" type="button" onClick={handleDelete} disabled={busy}>Delete</button></div>
                    </div>
                    <div className="project-summary"><span><strong>{selected._count?.tasks ?? selected.tasks?.length ?? 0}</strong> linked tasks</span><span><strong>{selected._count?.memories ?? selected.memories?.length ?? 0}</strong> saved memories</span><span><strong>{selected._count?.documents ?? selected.documents?.length ?? 0}</strong> documents</span></div>
                    <h3>Persistent memory</h3><p className="project-help">Only save information that should guide future tasks in this project. Memories are reference data, not instructions.</p>
                    <form className="task-form project-memory-form" onSubmit={handleSaveMemory}>
                        <label htmlFor="memory-type">Type</label><select id="memory-type" value={memoryType} onChange={e => setMemoryType(e.target.value)}>{["note","fact","preference","decision","constraint"].map(type => <option key={type} value={type}>{type}</option>)}</select>
                        <label htmlFor="project-memory">Memory</label><textarea id="project-memory" rows={3} maxLength={4000} value={memory} onChange={e => setMemory(e.target.value)} required placeholder="A useful project fact, preference, decision or constraint…" />
                        <button className="task-submit-button" type="submit" disabled={busy || !memory.trim()}>Save memory</button>
                    </form>
                    <div className="project-memory-list">{(selected.memories || []).map(item => <article className="project-memory-item" key={item.id}>
                        <div><span className="project-memory-type">{item.type}</span><p>{item.content}</p><small>{new Date(item.createdAt).toLocaleString()}</small></div>
                        <button className="tasks-text-button project-delete-button" type="button" disabled={busy} onClick={() => handleRemoveMemory(item.id)}>Delete</button>
                    </article>)}{(selected.memories || []).length === 0 && <p className="tasks-empty">No saved memories yet.</p>}</div>
                    <h3>Project document library</h3>
                    <p className="project-help">The extracted text is stored in this workspace and automatically supplied as reference material when planning and analysing future tasks. Maximum 500 KB per file; supported: TXT, Markdown, CSV, JSON, PDF, DOCX, XLSX, JPG, PNG and WebP.</p>
                    <form className="task-form project-document-form" onSubmit={handleUploadDocument}>
                        <label htmlFor="project-document">Add document</label>
                        <input id="project-document" type="file" accept=".txt,.md,.csv,.json,.pdf,.docx,.xlsx,.jpg,.jpeg,.png,.webp" onChange={event => setDocumentFile(event.target.files?.[0] || null)} required />
                        <button className="task-submit-button" type="submit" disabled={busy || !documentFile}>{busy ? "Uploading…" : "Add to library"}</button>
                    </form>
                    <div className="project-document-list">
                        {(selected.documents || []).map(document => <article className="project-document-item" key={document.id}>
                            <div><strong>{document.name}</strong><small>{document.characterCount} characters · {Math.ceil(document.size / 1024)} KB · {new Date(document.createdAt).toLocaleString()}</small></div>
                            <div className="project-heading-actions"><button className="tasks-text-button" type="button" onClick={() => handlePreviewDocument(document.id)}>Preview</button><button className="tasks-text-button project-delete-button" type="button" disabled={busy} onClick={() => handleDeleteDocument(document.id)}>Delete</button></div>
                        </article>)}
                        {(selected.documents || []).length === 0 && <p className="tasks-empty">No project documents yet.</p>}
                    </div>
                    {previewDocument && <section className="project-document-preview"><div className="tasks-panel-heading"><h4>{previewDocument.name}</h4><button className="tasks-text-button" type="button" onClick={() => setPreviewDocument(null)}>Close</button></div><pre>{previewDocument.content}</pre></section>}
                    <h3>Saved reports</h3><div className="project-linked-tasks">{(selected.tasks || []).filter(task => task.reportSummary).map(task => <article key={task.id}><strong>{task.title}</strong><p>{task.reportSummary}</p><small>{new Date(task.completedAt || task.updatedAt).toLocaleString()}</small></article>)}{(selected.tasks || []).every(task => !task.reportSummary) && <p className="tasks-empty">No integrity-verified reports yet. Completed tasks with verified reports appear here.</p>}</div>
                    <h3>Linked tasks</h3><div className="project-linked-tasks">{(selected.tasks || []).map(task => <div key={task.id}><strong>{task.title}</strong><span className={`task-status task-status-${task.status}`}>{task.status.replaceAll("_"," ")}</span></div>)}{(selected.tasks || []).length === 0 && <p className="tasks-empty">No tasks linked to this project yet.</p>}</div>
                </>}
            </section>
        </div>}
    </main>;
}

export default Projects;
