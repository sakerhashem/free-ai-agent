import { useCallback, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { createTask, getTask, getTasks, planTask, executeTask, approveTask, requireStepApproval, approveTaskStep, retryTask, updateTask, deleteTask, cancelTask, uploadTaskAttachment, attachProjectDocuments } from "../services/taskService";
import { getTaskStatusPresentation } from "../components/taskStatus";
import { buildTaskReportMarkdown, getRenderableTaskReport, getReportClaim, safeSourceUrl } from "../utils/taskReport";
import { getProjects, getProject } from "../services/projectService";

const ACTIVE_STATUSES = new Set(["queued", "planning", "planned", "running", "execution_failed", "planning_failed", "awaiting_approval"]);
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);

function displayStatus(status = "unknown") {
    return status.replaceAll("_", " ");
}

function formatDate(value) {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function formatJson(value) {
    if (value == null) return "";
    if (typeof value === "string") return value;
    return JSON.stringify(value, null, 2);
}

function collectSources(value, sources = new Set()) {
    if (typeof value === "string") {
        const matches = value.match(/https?:\/[^"s"'<>]+/g) || [];
        matches.forEach(source => sources.add(source.replace(/[),.;]+$/, "")));
    } else if (Array.isArray(value)) {
        value.forEach(item => collectSources(item, sources));
    } else if (value && typeof value === "object") {
        Object.values(value).forEach(item => collectSources(item, sources));
    }
    return [...sources];
}

function downloadTaskReport(report, taskTitle) {
    const markdown = buildTaskReportMarkdown(report, taskTitle);
    if (!markdown) return;

    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    const filename = String(taskTitle || "research-report")
        .normalize("NFKD")
        .replace(/[^a-z0-9]+/gi, "-")
        .replace(/^-|-$/g, "")
        .toLowerCase()
        .slice(0, 70) || "research-report";
    anchor.href = objectUrl;
    anchor.download = `${filename}.md`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(objectUrl);
}

function safeTextList(value) {
    return Array.isArray(value) ? value.filter(item => typeof item === "string") : [];
}

function StatusBadge({ status }) {
    return <span className={`task-status task-status-${status || "unknown"}`}>{displayStatus(status)}</span>;
}

function TaskStatus({ task }) {
    const presentation = getTaskStatusPresentation(task);
    return <span className={`task-status task-status-${presentation.className}`}>{presentation.label}</span>;
}

function ClaimEvidenceDetails({ claim }) {
    if (!claim) return null;

    const status = claim.validationStatus || "legacy";
    const sources = [...new Set([
        ...(Array.isArray(claim.sourceUrls) ? claim.sourceUrls : []),
        ...(Array.isArray(claim.sourceAssessments)
            ? claim.sourceAssessments.map(item => item?.sourceUrl)
            : [])
    ])].map(url => ({ raw: url, safe: safeSourceUrl(url) }));

    return (
        <div className={`task-claim-evidence task-claim-evidence-${status}`}>
            <span className={`task-claim-status task-claim-status-${status}`}>
                {status.replaceAll("_", " ")}
            </span>
            {claim.validationStatus !== "supported" && typeof claim.originalClaimText === "string" && (
                <p className="task-claim-original">
                    Claim assessed, not established: {claim.originalClaimText}
                </p>
            )}
            <details>
                <summary>Evidence and source assessment</summary>
                {sources.length > 0 && (
                    <ul className="task-claim-sources">
                        {sources.map(({ raw, safe }) => {
                            const assessment = claim.sourceAssessments?.find(item => item.sourceUrl === raw);
                            return (
                                <li key={raw}>
                                    {assessment && <strong>{assessment.status.replaceAll("_", " ")}: </strong>}
                                    {safe
                                        ? <a href={safe} target="_blank" rel="noreferrer">{raw}</a>
                                        : <span>{raw}</span>}
                                </li>
                            );
                        })}
                    </ul>
                )}
                {Array.isArray(claim.evidenceQuotes) && claim.evidenceQuotes.length > 0 && (
                    <ul className="task-claim-quotes">
                        {claim.evidenceQuotes.map((item, index) => (
                            <li key={`${item.sourceUrl}-${index}`}>
                                <blockquote>{item.quote}</blockquote>
                            </li>
                        ))}
                    </ul>
                )}
                {sources.length === 0 && <p>No retrieved source was available for this claim.</p>}
            </details>
        </div>
    );
}

function Tasks() {
    const [tasks, setTasks] = useState([]);
    const [selectedId, setSelectedId] = useState("");
    const [selectedTask, setSelectedTask] = useState(null);
    const [title, setTitle] = useState("");
    const [description, setDescription] = useState("");
    const [selectedFiles, setSelectedFiles] = useState([]);
    const [priority, setPriority] = useState("0");
    const [autoRun, setAutoRun] = useState(false);
    const [requiresApproval, setRequiresApproval] = useState(false);
    const [projects, setProjects] = useState([]);
    const [projectId, setProjectId] = useState("");
    const [projectDocuments, setProjectDocuments] = useState([]);
    const [selectedProjectDocumentIds, setSelectedProjectDocumentIds] = useState([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [formError, setFormError] = useState("");
    const [editOpen, setEditOpen] = useState(false);
    const [cancelOpen, setCancelOpen] = useState(false);
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [editTitle, setEditTitle] = useState("");
    const [editDescription, setEditDescription] = useState("");
    const [editPriority, setEditPriority] = useState("0");
    const [editProjectId, setEditProjectId] = useState("");
    const [editAutoRun, setEditAutoRun] = useState(false);
    const [editRequiresApproval, setEditRequiresApproval] = useState(false);
    const [actionLoading, setActionLoading] = useState(false);
    const [actionError, setActionError] = useState("");

    const refreshTasks = useCallback(async ({ showLoading = false } = {}) => {
        if (showLoading) setLoading(true);
        try {
            const latestTasks = await getTasks();
            setTasks(latestTasks);
            setError("");
            // Set selectedTask directly from the list so buttons appear immediately
            // without waiting for the detail endpoint (which may return 409).
            const selected = latestTasks.find(t => t.id === selectedId);
            if (selected) {
                setSelectedTask(selected);
            }
            setSelectedId(currentId => {
                if (currentId && latestTasks.some(task => task.id === currentId)) return currentId;
                return latestTasks[0]?.id || "";
            });
        } catch (fetchError) {
            setError(fetchError.message);
        } finally {
            if (showLoading) setLoading(false);
        }
    }, [selectedId]);

    const refreshSelectedTask = useCallback(async id => {
        if (!id) return;
        try {
            const latestTask = await getTask(id);
            // Only overwrite if this request is still for the currently selected task.
            if (latestTask.id !== selectedId) return;
            setSelectedTask(latestTask);
            setTasks(current => current.map(task => task.id === id ? { ...task, ...latestTask } : task));
            setError("");
        } catch (fetchError) {
            // Do not clear the existing selection if the detail refresh fails.
            setError(fetchError.message);
        }
    }, [selectedId]);

    useEffect(() => { getProjects().then(setProjects).catch(() => setProjects([])); }, []);

    useEffect(() => {
        let active = true;
        if (!projectId) return () => { active = false; };
        getProject(projectId)
            .then(project => { if (active) setProjectDocuments(Array.isArray(project?.documents) ? project.documents : []); })
            .catch(() => { if (active) setProjectDocuments([]); });
        return () => { active = false; };
    }, [projectId]);

    useEffect(() => {
        let active = true;
        getTasks()
            .then(latestTasks => {
                if (!active) return;
                setTasks(latestTasks);
                setError("");
                const selected = latestTasks.find(t => t.id === selectedId);
                if (selected) {
                    setSelectedTask(selected);
                }
                setSelectedId(currentId => {
                    if (currentId && latestTasks.some(task => task.id === currentId)) return currentId;
                    return latestTasks[0]?.id || "";
                });
            })
            .catch(fetchError => {
                if (active) setError(fetchError.message);
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => { active = false; };
    }, [selectedId]);

    useEffect(() => {
        if (!selectedId) return undefined;

        let active = true;
        const loadSelectedTask = async () => {
            try {
                const latestTask = await getTask(selectedId);
                if (!active) return;
                // Only overwrite if this request is still for the currently selected task.
                if (latestTask.id !== selectedId) return;
                setSelectedTask(latestTask);
                setTasks(current => current.map(task => task.id === selectedId ? { ...task, ...latestTask } : task));
                setError("");
            } catch (fetchError) {
                if (active) setError(fetchError.message);
            }
        };

        loadSelectedTask();
        const timer = window.setInterval(loadSelectedTask, 10000);
        return () => {
            active = false;
            window.clearInterval(timer);
        };
    }, [selectedId]);

    async function handleRefresh() {
        setRefreshing(true);
        try {
            await Promise.all([
                refreshTasks(),
                selectedId ? refreshSelectedTask(selectedId) : Promise.resolve()
            ]);
        } finally {
            setRefreshing(false);
        }
    }

    async function handleSubmit(event) {
        event.preventDefault();
        setFormError("");
        setError("");
        setSaving(true);

        try {
            const task = await createTask({
                title: title.trim(),
                description: description.trim(),
                priority: Number(priority),
                projectId: projectId || null,
                autoRun,
                requiresApproval
            });
            let createdTask = task;
            if (selectedProjectDocumentIds.length > 0) {
                createdTask = await attachProjectDocuments(task.id, selectedProjectDocumentIds);
            }
            setTasks(current => [createdTask, ...current.filter(existing => existing.id !== task.id)]);
            setSelectedId(task.id);
            for (const file of selectedFiles) {
                try {
                    createdTask = await uploadTaskAttachment(task.id, file);
                } catch (uploadError) {
                    setFormError(`Task created, but ${file.name} could not be attached: ${uploadError.message}`);
                    break;
                }
            }
            setSelectedTask(createdTask);
            setTasks(current => current.map(existing => existing.id === task.id ? createdTask : existing));
            setTitle("");
            setDescription("");
            setPriority("0");
            setAutoRun(false);
            setRequiresApproval(false);
            setProjectId("");
            setSelectedProjectDocumentIds([]);
            setProjectDocuments([]);
            setSelectedFiles([]);
        } catch (createError) {
            setFormError(createError.message);
        } finally {
            setSaving(false);
        }
    }

    async function handlePlan() {
        if (!displayedTask) return;
        setActionError("");
        setActionLoading(true);
        try {
            const result = await planTask(displayedTask.id);
            if (result.task) {
                setSelectedTask(result.task);
                setTasks(current => current.map(task => task.id === result.task.id ? result.task : task));
            }
            if (!result.success) setActionError(result.message || "The plan could not be created.");
        } catch (planError) {
            setActionError(planError.message);
        } finally {
            setActionLoading(false);
        }
    }

    async function handleExecute() {
        if (!displayedTask) return;
        const confirmed = window.confirm("Start this task now? The current execution tools perform read-only web searches and local text analysis.");
        if (!confirmed) return;
        setActionError("");
        setActionLoading(true);
        try {
            const result = await executeTask(displayedTask.id);
            if (result.task) {
                setSelectedTask(result.task);
                setTasks(current => current.map(task => task.id === result.task.id ? result.task : task));
            }
            if (!result.success) setActionError(result.message || "Task execution did not complete.");
        } catch (executionError) {
            setActionError(executionError.message);
        } finally {
            setActionLoading(false);
        }
    }

    async function handleApprove() {
        if (!displayedTask) return;
        setActionError("");
        setActionLoading(true);
        try {
            const updated = await approveTask(displayedTask.id);
            setSelectedTask(updated);
            setTasks(current => current.map(task => task.id === updated.id ? updated : task));
            await refreshSelectedTask(updated.id);
        } catch (approvalError) {
            setActionError(approvalError.message);
        } finally {
            setActionLoading(false);
        }
    }

    async function updateTaskAfterStepApproval(action, stepNumber) {
        if (!displayedTask) return;
        setActionError("");
        setActionLoading(true);
        try {
            const updated = await action(displayedTask.id, stepNumber);
            setSelectedTask(updated);
            setTasks(current => current.map(task => task.id === updated.id ? updated : task));
            await refreshSelectedTask(updated.id);
        } catch (approvalError) {
            setActionError(approvalError.message);
        } finally {
            setActionLoading(false);
        }
    }

    async function handleRetry() {
        if (!displayedTask) return;
        setActionError("");
        setActionLoading(true);
        try {
            const updated = await retryTask(displayedTask.id);
            setSelectedTask(updated);
            setTasks(current => current.map(task => task.id === updated.id ? updated : task));
            await refreshSelectedTask(updated.id);
        } catch (retryError) {
            setActionError(retryError.message);
        } finally {
            setActionLoading(false);
        }
    }

    async function handleUpdate() {
        if (!displayedTask) return;
        setActionError("");
        setActionLoading(true);
        try {
            const updated = await updateTask(displayedTask.id, {
                title: editTitle.trim(),
                description: editDescription.trim(),
                priority: Number(editPriority),
                autoRun: editAutoRun,
                requiresApproval: editRequiresApproval,
                ...(projects.length > 0 ? { projectId: editProjectId || null } : {})
            });
            setSelectedTask(updated);
            setTasks(current => current.map(task => task.id === updated.id ? updated : task));
            setEditOpen(false);
            setEditTitle("");
            setEditDescription("");
            setEditPriority("0");
            setEditProjectId("");
            setEditAutoRun(false);
            setEditRequiresApproval(false);
            await refreshSelectedTask(updated.id);
        } catch (updateError) {
            setActionError(updateError.message);
        } finally {
            setActionLoading(false);
        }
    }

    async function handleCancel() {
        if (!displayedTask) return;
        setActionError("");
        setActionLoading(true);
        try {
            const updated = await cancelTask(displayedTask.id);
            setSelectedTask(updated);
            setTasks(current => current.map(task => task.id === updated.id ? updated : task));
            setCancelOpen(false);
            await refreshSelectedTask(updated.id);
        } catch (cancelError) {
            setActionError(cancelError.message);
        } finally {
            setActionLoading(false);
        }
    }

    async function handleDelete() {
        if (!displayedTask) return;
        setActionError("");
        setActionLoading(true);
        try {
            await deleteTask(displayedTask.id);
            setTasks(current => current.filter(task => task.id !== displayedTask.id));
            setSelectedId("");
            setSelectedTask(null);
            setDeleteOpen(false);
        } catch (deleteError) {
            setActionError(deleteError.message);
        } finally {
            setActionLoading(false);
        }
    }

    function openEdit(task) {
        setEditTitle(task.title);
        setEditDescription(task.description);
        setEditPriority(String(task.priority ?? 0));
        setEditProjectId(task.project?.id || task.projectId || "");
        setEditAutoRun(task.autoRun === true);
        setEditRequiresApproval(task.requiresApproval === true);
        setEditOpen(true);
    }

    const displayedTask = selectedTask?.id === selectedId ? selectedTask : null;
    const steps = [...(displayedTask?.steps || [])].sort((a, b) => a.stepNumber - b.stepNumber);
    const progress = Math.min(100, Math.max(0, Number(displayedTask?.progress) || 0));
    const report = getRenderableTaskReport(displayedTask);
    const findings = safeTextList(report?.findings);
    const comparisons = safeTextList(report?.comparisons);
    const conclusions = safeTextList(report?.conclusions);
    const missingInformation = safeTextList(report?.missingInformation);
    const renderClaimList = (section, items) => (
        <ul>
            {items.map((item, index) => (
                <li key={index}>
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{item}</ReactMarkdown>
                    <ClaimEvidenceDetails claim={getReportClaim(report, section, index)} />
                </li>
            ))}
        </ul>
    );

    return (
        <main className="tasks-page">
            <header className="tasks-header">
                <div>
                    <p className="tasks-eyebrow">AUTONOMOUS TASK ENGINE</p>
                    <h1>Tasks</h1>
                    <p>Create a task and follow its plan and progress.</p>
                </div>
                <button className="refresh-button" type="button" onClick={handleRefresh} disabled={refreshing}>
                    {refreshing ? "Refreshing…" : "Refresh tasks"}
                </button>
            </header>

            {error && <p className="error-message" role="alert">{error}</p>}

            <div className="tasks-layout">
                <section className="tasks-main-column" aria-label="Task list and details">
                    <section className="tasks-panel">
                        <div className="tasks-panel-heading">
                            <div>
                                <h2>Your tasks</h2>
                                <p>{tasks.length} {tasks.length === 1 ? "task" : "tasks"}</p>
                            </div>
                        </div>

                        {loading ? <p className="tasks-empty">Loading tasks…</p> : tasks.length === 0 ? (
                            <p className="tasks-empty">No tasks yet. Create one to get started.</p>
                        ):(
                        <div className="task-list">
                            {tasks.map(task => (
                                <div
                                    className={`task-list-item${selectedId === task.id ? " selected" : ""}`}
                                    key={task.id}
                                >
                                    <button
                                        className="task-list-select"
                                        type="button"
                                        onClick={() => {
                                            setSelectedTask(task);
                                            setSelectedId(task.id);
                                        }}
                                        aria-pressed={selectedId === task.id}
                                    >
                                        <span className="task-list-title">{task.title}</span>
                                        <span className="task-list-meta">
                                            Priority {task.priority ?? 0} · Updated {formatDate(task.updatedAt || task.createdAt)}
                                        </span>
                                        {task.integrity?.valid === false && (
                                            <span className="task-integrity-list-warning">
                                                Stored result is not verified as successfully completed.
                                            </span>
                                        )}
                                        {ACTIVE_STATUSES.has(task.status) && Number(task.progress) > 0 && (
                                            <span className="task-list-progress" aria-label={`${task.progress}% complete`}>
                                                <span style={{ width: `${Math.min(100, task.progress)}%` }} />
                                            </span>
                                        )}
                                    </button>

                                    <div className="task-list-actions">
                                        <TaskStatus task={task} />

                                        {!TERMINAL_STATUSES.has(task.status) && task.status !== "running" && (
                                            <button
                                                type="button"
                                                className="task-icon-button"
                                                title="Bewerken"
                                                aria-label={`Bewerk ${task.title}`}
                                                onClick={() => {
                                                    setSelectedTask(task);
                                                    setSelectedId(task.id);
                                                    openEdit(task);
                                                }}
                                            >
                                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                                    <path d="M12 20h9" />
                                                    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z" />
                                                </svg>
                                            </button>
                                        )}

                                        {["failed", "execution_failed"].includes(task.status) && (
                                            <button
                                                type="button"
                                                className="task-icon-button"
                                                title="Opnieuw starten"
                                                aria-label={`Herstart ${task.title}`}
                                                disabled={actionLoading}
                                                onClick={async () => {
                                                    setSelectedTask(task);
                                                    setSelectedId(task.id);
                                                    setActionError("");
                                                    setActionLoading(true);
                                                    try {
                                                        const updated = await retryTask(task.id);
                                                        setSelectedTask(updated);
                                                        setTasks(current => current.map(item =>
                                                            item.id === updated.id ? updated : item
                                                        ));
                                                        await refreshTasks();
                                                    } catch (retryError) {
                                                        setActionError(retryError.message);
                                                    } finally {
                                                        setActionLoading(false);
                                                    }
                                                }}
                                            >
                                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                                    <path d="M20 7v5h-5" />
                                                    <path d="M4 17v-5h5" />
                                                    <path d="M5.6 9a7 7 0 0 1 11.6-2L20 12" />
                                                    <path d="M4 12l2.8 5a7 7 0 0 0 11.6-2" />
                                                </svg>
                                            </button>
                                        )}

                                        {!(
                                            task.status === "running" &&
                                            task.leaseExpiresAt &&
                                            new Date(task.leaseExpiresAt) > new Date()
                                        ) && (
                                            <button
                                                type="button"
                                                className="task-icon-button task-icon-delete"
                                                title="Verwijderen"
                                                aria-label={`Verwijder ${task.title}`}
                                                onClick={() => {
                                                    setSelectedTask(task);
                                                    setSelectedId(task.id);
                                                    setDeleteOpen(true);
                                                }}
                                            >
                                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                                    <path d="M3 6h18" />
                                                    <path d="M8 6V4h8v2" />
                                                    <path d="m19 6-1 14H6L5 6" />
                                                    <path d="M10 11v5M14 11v5" />
                                                </svg>
                                            </button>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                        )}
                    </section>

                    <section className="tasks-panel task-details-panel">
                        <div className="tasks-panel-heading">
                            <div>
                                <h2>Task details</h2>
                                <p>{displayedTask ? "Progress refreshes automatically every 10 seconds." : "Select a task to view its details."}</p>
                            </div>
                            {displayedTask && (
                                <button
                                    className="tasks-text-button"
                                    type="button"
                                    onClick={() => refreshSelectedTask(displayedTask.id)}
                                >
                                    Refresh details
                                </button>
                            )}
                        </div>

                        {!displayedTask ? <p className="tasks-empty">No task selected.</p> : (
                            <>
                                <div className="task-detail-heading">
                                    <div>
                                        <h3>{displayedTask.title}</h3>
                                        <TaskStatus task={displayedTask} />
                                    </div>
                                    <span className="task-progress-label">{progress}% complete</span>
                                </div>
                                {displayedTask.integrity?.valid === false && (
                                    <div className="task-integrity-warning" role="alert">
                                        <strong>Integrity unverified</strong>
                                        <p>{getTaskStatusPresentation(displayedTask).warning}</p>
                                        {typeof displayedTask.integrity.error === "string" && displayedTask.integrity.error && (
                                            <p>Validation detail: {displayedTask.integrity.error}</p>
                                        )}
                                    </div>
                                )}
                                <div className="task-progress-track" role="progressbar" aria-label="Task progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow={progress}>
                                    <span style={{ width: `${progress}%` }} />
                                </div>
                                <p className="task-description">{displayedTask.description}</p>
                                {displayedTask.plan?.taskClassification?.category && (
                                    <p className="task-classification">
                                        Detected task category: <strong>{displayStatus(displayedTask.plan.taskClassification.category)}</strong>
                                        <span> · Automatic classification is a planning hint, not a restriction.</span>
                                    </p>
                                )}
                                <div className="task-metadata">
                                    <span>Priority <strong>{displayedTask.priority ?? 0}</strong></span>
                                    <span>Automatic execution <strong>{displayedTask.autoRun ? "Enabled" : "Off"}</strong></span>
                                    <span>Human approval <strong>{displayedTask.requiresApproval ? (displayedTask.approvalStatus === "approved" ? "Approved" : "Required") : "Not required"}</strong></span>
                                    <span>Attempts <strong>{displayedTask.attempts ?? 0}/{displayedTask.maxAttempts ?? 3}</strong></span>
                                    <span>Created <strong>{formatDate(displayedTask.createdAt)}</strong></span>
                                    <span>Updated <strong>{formatDate(displayedTask.updatedAt)}</strong></span>
                                </div>

                                <div className="task-actions">
                                    <>
                                        {["queued", "planning_failed"].includes(displayedTask.status) && (
                                            <button className="task-action-button task-action-plan" type="button" onClick={handlePlan} disabled={actionLoading}>
                                                {actionLoading ? "Planning…" : "Create plan"}
                                            </button>
                                        )}
                                        {displayedTask.status === "planning" && <span className="task-action-note">The agent is creating a plan…</span>}
                                        {displayedTask.status === "awaiting_approval" && displayedTask.requiresApproval && displayedTask.approvalStatus !== "approved" && (
                                            <button className="task-action-button task-action-execute" type="button" onClick={handleApprove} disabled={actionLoading}>
                                                {actionLoading ? "Approving…" : "Approve task"}
                                            </button>
                                        )}
                                        {displayedTask.status === "planned" && (
                                            <button className="task-action-button task-action-execute" type="button" onClick={handleExecute} disabled={actionLoading}>
                                                {actionLoading ? "Starting…" : "Start execution"}
                                            </button>
                                        )}
                                        {[`failed`, `execution_failed`].includes(displayedTask.status) && (
                                            <button
                                                className="task-action-button task-action-retry"
                                                type="button"
                                                onClick={handleRetry}
                                                disabled={actionLoading}
                                            >
                                                {actionLoading ? "Herstarten…" : "Opnieuw proberen"}
                                            </button>
                                        )}
                                        {!TERMINAL_STATUSES.has(displayedTask.status) && (
                                            <button
                                                className="task-action-button task-action-edit"
                                                type="button"
                                                onClick={() => openEdit(displayedTask)}
                                                disabled={actionLoading || displayedTask.status === "running"}
                                            >
                                                Bewerken
                                            </button>
                                        )}
                                        {ACTIVE_STATUSES.has(displayedTask.status) && (
                                            <button
                                                className="task-action-button task-action-cancel"
                                                type="button"
                                                onClick={() => { setCancelOpen(true); }}
                                                disabled={actionLoading}
                                            >
                                                Annuleren
                                            </button>
                                        )}
                                        {!(
                                            displayedTask.status === "running" &&
                                            displayedTask.leaseExpiresAt &&
                                            new Date(displayedTask.leaseExpiresAt) > new Date()
                                        ) && (
                                            <button
                                                className="task-action-button task-action-delete"
                                                type="button"
                                                onClick={() => { setDeleteOpen(true); }}
                                                disabled={actionLoading}
                                            >
                                                Verwijderen
                                            </button>
                                        )}
                                    </>
                                </div>

                                {actionError && <p className="error-message" role="alert">{actionError}</p>}

                                {displayedTask.error && (
                                    <div className="task-error-block">
                                        <h4>Task error</h4>
                                        <p>{displayedTask.error}</p>
                                    </div>
                                )}

                                {displayedTask.result != null && (
                                    report ? (
                                        <section className="task-final-report" aria-label="Final task report">
                                            <div className="task-report-heading">
                                                <div>
                                                    <h4>Final report</h4>
                                                    <span>{report.provider && report.model
                                                        ? `Prepared with ${report.provider} · ${report.model}`
                                                        : "Prepared from stored step results"}</span>
                                                </div>
                                                <button
                                                    type="button"
                                                    className="task-report-export"
                                                    onClick={() => downloadTaskReport(report, displayedTask.title)}
                                                >
                                                    Export Markdown
                                                </button>
                                            </div>
                                            <section>
                                                <h5>Summary</h5>
                                                <p>{typeof report.summary === "string" && report.summary.trim() ? report.summary : "No summary is available in this stored report."}</p>
                                            </section>
                                            {findings.length > 0 && <section><h5>Findings</h5>{renderClaimList("findings", findings)}</section>}
                                            {comparisons.length > 0 && <section><h5>Comparisons</h5>{renderClaimList("comparisons", comparisons)}</section>}
                                            {conclusions.length > 0 && <section><h5>Conclusions</h5>{renderClaimList("conclusions", conclusions)}</section>}
                                            {missingInformation.length > 0 && <section className="task-report-missing"><h5>Missing information</h5><ul>{missingInformation.map((item, index) => <li key={index}>{item}</li>)}</ul></section>}
                                            {collectSources(report.stepResults).length > 0 && <section><h5>Sources in stored step results</h5><ul className="task-report-sources">{collectSources(report.stepResults).map(source => <li key={source}><a href={source} target="_blank" rel="noreferrer">{source}</a></li>)}</ul></section>}
                                            <details className="task-raw-json"><summary>Original task result JSON</summary><pre>{formatJson(report)}</pre></details>
                                        </section>
                                    ) : (
                                        <div className="task-integrity-warning" role="status">
                                            Stored result is not displayed because its integrity is unverified or its report format is unsupported.
                                        </div>
                                    )
                                )}

                                {Array.isArray(displayedTask.attachments) && displayedTask.attachments.length > 0 && (
                                    <section className="task-attachments">
                                        <h4>Attached documents</h4>
                                        <ul>{displayedTask.attachments.map(file => <li key={file.id}>{file.name}</li>)}</ul>
                                    </section>
                                )}
                                <div className="task-steps-heading">
                                    <h4>Plan steps</h4>
                                    <span>{steps.length} {steps.length === 1 ? "step" : "steps"}</span>
                                </div>
                                {steps.length === 0 ? <p className="tasks-empty">The worker has not created a plan yet.</p> : (
                                    <ol className="task-steps-list">
                                        {steps.map(step => (
                                            <li className="task-step" key={step.id}>
                                                <div className="task-step-heading">
                                                    <span className="task-step-number">{step.stepNumber}</span>
                                                    <div className="task-step-title">
                                                        <h5>{step.title}</h5>
                                                        <span>{step.toolName || "No tool"}</span>
                                                    </div>
                                                    <StatusBadge status={step.status} />
                                                </div>
                                                <p className="task-step-description">{step.description}</p>
                                                {Array.isArray(step.dependsOn) && step.dependsOn.length > 0 && (
                                                    <p className="task-step-dependencies">
                                                        Depends on step{step.dependsOn.length > 1 ? "s" : ""}: {step.dependsOn.join(", ")}
                                                    </p>
                                                )}
                                                <p className="task-step-attempts">Attempts {step.attempts ?? 0}/{step.maxAttempts ?? 3}</p>
                                                {step.requiresApproval && <p className="task-step-dependencies">Human approval: {step.approvalStatus === "approved" ? "Approved" : "Required"}</p>}
                                                {!["running", "completed", "failed", "cancelled"].includes(step.status) && !step.requiresApproval && ["planned", "awaiting_approval", "execution_failed"].includes(displayedTask.status) && (
                                                    <button className="task-action-button" type="button" onClick={() => updateTaskAfterStepApproval(requireStepApproval, step.stepNumber)} disabled={actionLoading}>
                                                        Require approval for this step
                                                    </button>
                                                )}
                                                {step.requiresApproval && step.approvalStatus !== "approved" && ["pending", "retrying", "awaiting_approval"].includes(step.status) && (
                                                    <button className="task-action-button task-action-execute" type="button" onClick={() => updateTaskAfterStepApproval(approveTaskStep, step.stepNumber)} disabled={actionLoading}>
                                                        {actionLoading ? "Approving…" : "Approve step"}
                                                    </button>
                                                )}
                                                {step.error && <p className="task-error-inline">{step.error}</p>}
                                                {step.output != null && (
                                                    <details className="task-output-block">
                                                        <summary>Step result · original JSON</summary>
                                                        <pre>{formatJson(step.output)}</pre>
                                                    </details>
                                                )}
                                            </li>
                                        ))}
                                    </ol>
                                )}
                            </>
                        )}
                    </section>
                </section>

                <aside className="tasks-panel create-task-panel">
                    <div className="tasks-panel-heading">
                        <div>
                            <h2>Give the agent an assignment</h2>
                            <p>Describe the result you want. The agent will classify the task and prepare a step-by-step plan.</p>
                        </div>
                    </div>
                    <form className="task-form" onSubmit={handleSubmit}>
                        <label htmlFor="task-title">Title (optional)</label>
                        <input
                            id="task-title"
                            name="title"
                            maxLength="160"
                            value={title}
                            onChange={event => setTitle(event.target.value)}
                            placeholder="Optional short title"
                        />

                        <label htmlFor="task-description">Description</label>
                        <textarea
                            id="task-description"
                            name="description"
                            maxLength="10000"
                            minLength="1"
                            required
                            rows="6"
                            value={description}
                            onChange={event => setDescription(event.target.value)}
                            placeholder="Describe what you want the agent to do and what a useful result should contain. It can be research, planning, analysis, or another supported task."
                        />

                        <label htmlFor="task-files">Documents and images (optional)</label>
                        <input id="task-files" name="files" type="file" multiple
                            accept=".txt,.md,.csv,.json,.pdf,.docx,.xlsx,.jpg,.jpeg,.png,.webp,text/plain,text/markdown,text/csv,application/json,application/pdf,image/jpeg,image/png,image/webp,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                            onChange={event => {
                                const files = Array.from(event.target.files || []);
                                if (files.some(file => !/\.(txt|md|csv|json|pdf|docx|xlsx|jpe?g|png|webp)$/i.test(file.name))) {
                                    setFormError("Supported: TXT, MD, CSV, JSON, PDF, DOCX, XLSX, JPG, PNG and WebP.");
                                    setSelectedFiles([]);
                                    event.target.value = "";
                                    return;
                                }
                                if (files.length + selectedProjectDocumentIds.length > 5) {
                                    setFormError("A task can use no more than 5 uploaded and saved documents combined.");
                                    setSelectedFiles([]);
                                    event.target.value = "";
                                    return;
                                }
                                const oversized = files.find(file => file.size > 500 * 1024);
                                if (oversized) {
                                    setFormError(`${oversized.name} exceeds the 500 KB upload limit.`);
                                    setSelectedFiles([]);
                                    event.target.value = "";
                                    return;
                                }
                                if (files.reduce((total, file) => total + file.size, 0) > 700 * 1024) {
                                    setFormError("All selected files together must stay under 700 KB.");
                                    setSelectedFiles([]);
                                    event.target.value = "";
                                    return;
                                }
                                setFormError("");
                                setSelectedFiles(files);
                            }}
                        />
                        <p className="task-form-note">Supported: TXT, Markdown, CSV, JSON, PDF, Word (DOCX), Excel (XLSX), JPG, PNG and WebP. Images are processed with OCR (English and Dutch). Maximum 5 files, 500 KB per file; extracted text is limited to 20,000 characters per file.</p>
                        {selectedFiles.length > 0 && <ul className="task-attachment-preview">
                            {selectedFiles.map(file => <li key={file.name}>{file.name} · {Math.ceil(file.size / 1024)} KB</li>)}
                        </ul>}

                        {projects.length > 0 && <>
                            <label htmlFor="task-project">Project workspace (optional)</label>
                            <select id="task-project" value={projectId} onChange={event => { setProjectDocuments([]); setSelectedProjectDocumentIds([]); setProjectId(event.target.value); }}>
                                <option value="">No project</option>
                                {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                            </select>
                        </>}
                        {projectId && projectDocuments.length > 0 && <>
                            <label htmlFor="task-project-documents">Use saved project documents (optional)</label>
                            <select
                                id="task-project-documents"
                                multiple
                                value={selectedProjectDocumentIds}
                                onChange={event => {
                                    const selected = Array.from(event.target.selectedOptions, option => option.value);
                                    if (selected.length + selectedFiles.length > 5) {
                                        setFormError("A task can use no more than 5 uploaded and saved documents combined.");
                                        return;
                                    }
                                    setFormError("");
                                    setSelectedProjectDocumentIds(selected);
                                }}
                                size={Math.min(5, Math.max(2, projectDocuments.length))}
                            >
                                {projectDocuments.map(document => (
                                    <option key={document.id} value={document.id}>{document.name}</option>
                                ))}
                            </select>
                            <p className="task-form-note">Select one or more files already stored in this project. Their extracted text is attached to this task; the original upload is not copied.</p>
                        </>}

                        <label htmlFor="task-priority">Priority</label>
                        <select id="task-priority" name="priority" value={priority} onChange={event => setPriority(event.target.value)}>
                            {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(value => (
                                <option key={value} value={value}>{value}{value === 10 ? " · Highest" : value === 0 ? " · Normal" : ""}</option>
                            ))}
                        </select>

                        <label className="task-auto-run-option">
                            <input type="checkbox" checked={autoRun} onChange={event => setAutoRun(event.target.checked)} />
                            Automatically run this task when the cloud worker is enabled
                        </label>
                        <p className="task-form-note">Automatic execution is opt-in. The worker only processes tasks with this setting enabled; creating a task never starts execution immediately.</p>
                        <label className="task-auto-run-option">
                            <input type="checkbox" checked={requiresApproval} onChange={event => setRequiresApproval(event.target.checked)} />
                            Require my approval after the plan is created
                        </label>
                        <p className="task-form-note">The agent will prepare its plan but cannot execute it until you approve it. Approval does not start the worker; automatic execution remains separately opt-in.</p>
                        {formError && <p className="error-message" role="alert">{formError}</p>}
                        <button className="task-submit-button" type="submit" disabled={saving}>
                            {saving ? "Creating…" : "Create task"}
                        </button>
                        <p className="task-form-note">Leave the title empty to generate it from your instruction. Creating a task does not start execution; review the plan before choosing Start execution.</p>
                    </form>
                </aside>
            </div>
        {editOpen && (
            <div className="task-dialog-overlay" role="dialog" aria-modal="true" aria-label="Bewerk taak">
                <div className="task-dialog">
                    <div className="task-dialog-heading">
                        <h3>Taak bewerken</h3>
                        <button className="task-dialog-close" type="button" onClick={() => setEditOpen(false)}>×</button>
                    </div>
                    <form className="task-edit-form" onSubmit={event => { event.preventDefault(); handleUpdate(); }}>
                        <label htmlFor="edit-title">Titel</label>
                        <input
                            id="edit-title"
                            maxLength="160"
                            required
                            value={editTitle}
                            onChange={event => setEditTitle(event.target.value)}
                            placeholder="Titel van de taak"
                        />

                        <label htmlFor="edit-description">Beschrijving</label>
                        <textarea
                            id="edit-description"
                            maxLength="10000"
                            minLength="1"
                            required
                            rows="6"
                            value={editDescription}
                            onChange={event => setEditDescription(event.target.value)}
                            placeholder="Beschrijf de taak en het gewenste resultaat."
                        />

                        {projects.length > 0 && <>
                            <label htmlFor="edit-project">Projectwerkruimte</label>
                            <select id="edit-project" value={editProjectId} onChange={event => setEditProjectId(event.target.value)}>
                                <option value="">Geen project</option>
                                {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                            </select>
                        </>}

                        <label className="task-auto-run-option">
                            <input type="checkbox" checked={editAutoRun} onChange={event => setEditAutoRun(event.target.checked)} />
                            Automatically run this task when the cloud worker is enabled
                        </label>

                        <label className="task-auto-run-option">
                            <input type="checkbox" checked={editRequiresApproval} onChange={event => setEditRequiresApproval(event.target.checked)} />
                            Require my approval before execution
                        </label>

                        <label htmlFor="edit-priority">Prioriteit (0-10)</label>
                        <select id="edit-priority" value={editPriority} onChange={event => setEditPriority(event.target.value)}>
                            {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(value => (
                                <option key={value} value={value}>{value}{value === 10 ? " · Hoogst" : value === 0 ? " · Normaal" : ""}</option>
                            ))}
                        </select>

                        {actionError && <p className="error-message" role="alert">{actionError}</p>}

                        <div className="task-dialog-actions">
                            <button type="button" className="task-dialog-cancel" onClick={() => setEditOpen(false)}>Annuleren</button>
                            <button type="submit" className="task-dialog-save" disabled={actionLoading}>
                                {actionLoading ? "Opslaan…" : "Opslaan"}
                            </button>
                        </div>
                    </form>
                </div>
            </div>
        )}

        {cancelOpen && displayedTask && (
            <div className="task-dialog-overlay" role="dialog" aria-modal="true" aria-label="Annuleer taak">
                <div className="task-dialog task-dialog-confirm">
                    <div className="task-dialog-heading">
                        <h3>Taak annuleren</h3>
                        <button className="task-dialog-close" type="button" onClick={() => setCancelOpen(false)}>×</button>
                    </div>
                    <p>Weet u zeker dat u de taak <strong>{displayedTask.title}</strong> wilt annuleren? Lopende stappen worden gestopt.</p>
                    <div className="task-dialog-actions">
                        <button type="button" className="task-dialog-cancel" onClick={() => setCancelOpen(false)}>Nee</button>
                        <button type="button" className="task-dialog-confirm" onClick={handleCancel} disabled={actionLoading}>
                            {actionLoading ? "Annuleren…" : "Ja, annuleren"}
                        </button>
                    </div>
                </div>
            </div>
        )}

        {deleteOpen && displayedTask && (
            <div className="task-dialog-overlay" role="dialog" aria-modal="true" aria-label="Verwijder taak">
                <div className="task-dialog task-dialog-confirm">
                    <div className="task-dialog-heading">
                        <h3>Taak verwijderen</h3>
                        <button className="task-dialog-close" type="button" onClick={() => setDeleteOpen(false)}>×</button>
                    </div>
                    <p>Weet u zeker dat u de taak <strong>{displayedTask.title}</strong> en alle bijbehorende stappen wilt verwijderen? Dit kan niet ongedaan worden gemaakt.</p>
                    <div className="task-dialog-actions">
                        <button type="button" className="task-dialog-cancel" onClick={() => setDeleteOpen(false)}>Nee</button>
                        <button type="button" className="task-dialog-confirm" onClick={handleDelete} disabled={actionLoading}>
                            {actionLoading ? "Verwijderen…" : "Ja, verwijderen"}
                        </button>
                    </div>
                </div>
            </div>
        )}

        </main>
    );
}

export default Tasks;
        if (!displayedTask) return;
        setActionError("");
        setActionLoading(true);
        try {
            const updated = await retryTask(displayedTask.id);
            setSelectedTask(updated);
            setTasks(current => current.map(task => task.id === updated.id ? updated : task));
            await refreshSelectedTask(updated.id);
        } catch (retryError) {
            setActionError(retryError.message);
        } finally {
            setActionLoading(false);
        }
    }

    async function handleUpdate() {
        if (!displayedTask) return;
        setActionError("");
        setActionLoading(true);
        try {
            const updated = await updateTask(displayedTask.id, {
                title: editTitle.trim(),
                description: editDescription.trim(),
                priority: Number(editPriority),
                autoRun: editAutoRun,
                requiresApproval: editRequiresApproval,
                ...(projects.length > 0 ? { projectId: editProjectId || null } : {})
            });
            setSelectedTask(updated);
            setTasks(current => current.map(task => task.id === updated.id ? updated : task));
            setEditOpen(false);
            setEditTitle("");
            setEditDescription("");
            setEditPriority("0");
            setEditProjectId("");
            setEditAutoRun(false);
            setEditRequiresApproval(false);
            await refreshSelectedTask(updated.id);
        } catch (updateError) {
            setActionError(updateError.message);
        } finally {
            setActionLoading(false);
        }
    }

    async function handleCancel() {
        if (!displayedTask) return;
        setActionError("");
        setActionLoading(true);
        try {
            const updated = await cancelTask(displayedTask.id);
            setSelectedTask(updated);
            setTasks(current => current.map(task => task.id === updated.id ? updated : task));
            setCancelOpen(false);
            await refreshSelectedTask(updated.id);
        } catch (cancelError) {
            setActionError(cancelError.message);
        } finally {
            setActionLoading(false);
        }
    }

    async function handleDelete() {
        if (!displayedTask) return;
        setActionError("");
        setActionLoading(true);
        try {
            await deleteTask(displayedTask.id);
            setTasks(current => current.filter(task => task.id !== displayedTask.id));
            setSelectedId("");
            setSelectedTask(null);
            setDeleteOpen(false);
        } catch (deleteError) {
            setActionError(deleteError.message);
        } finally {
            setActionLoading(false);
        }
    }

    function openEdit(task) {
        setEditTitle(task.title);
        setEditDescription(task.description);
        setEditPriority(String(task.priority ?? 0));
        setEditProjectId(task.project?.id || task.projectId || "");
        setEditAutoRun(task.autoRun === true);
        setEditRequiresApproval(task.requiresApproval === true);
        setEditOpen(true);
    }

    const displayedTask = selectedTask?.id === selectedId ? selectedTask : null;
    const steps = [...(displayedTask?.steps || [])].sort((a, b) => a.stepNumber - b.stepNumber);
    const progress = Math.min(100, Math.max(0, Number(displayedTask?.progress) || 0));
    const report = getRenderableTaskReport(displayedTask);
    const findings = safeTextList(report?.findings);
    const comparisons = safeTextList(report?.comparisons);
    const conclusions = safeTextList(report?.conclusions);
    const missingInformation = safeTextList(report?.missingInformation);
    const renderClaimList = (section, items) => (
        <ul>
            {items.map((item, index) => (
                <li key={index}>
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{item}</ReactMarkdown>
                    <ClaimEvidenceDetails claim={getReportClaim(report, section, index)} />
                </li>
            ))}
        </ul>
    );

    return (
        <main className="tasks-page">
            <header className="tasks-header">
                <div>
                    <p className="tasks-eyebrow">AUTONOMOUS TASK ENGINE</p>
                    <h1>Tasks</h1>
                    <p>Create a task and follow its plan and progress.</p>
                </div>
                <button className="refresh-button" type="button" onClick={handleRefresh} disabled={refreshing}>
                    {refreshing ? "Refreshing…" : "Refresh tasks"}
                </button>
            </header>

            {error && <p className="error-message" role="alert">{error}</p>}

            <div className="tasks-layout">
                <section className="tasks-main-column" aria-label="Task list and details">
                    <section className="tasks-panel">
                        <div className="tasks-panel-heading">
                            <div>
                                <h2>Your tasks</h2>
                                <p>{tasks.length} {tasks.length === 1 ? "task" : "tasks"}</p>
                            </div>
                        </div>

                        {loading ? <p className="tasks-empty">Loading tasks…</p> : tasks.length === 0 ? (
                            <p className="tasks-empty">No tasks yet. Create one to get started.</p>
                        ):(
                        <div className="task-list">
                            {tasks.map(task => (
                                <div
                                    className={`task-list-item${selectedId === task.id ? " selected" : ""}`}
                                    key={task.id}
                                >
                                    <button
                                        className="task-list-select"
                                        type="button"
                                        onClick={() => {
                                            setSelectedTask(task);
                                            setSelectedId(task.id);
                                        }}
                                        aria-pressed={selectedId === task.id}
                                    >
                                        <span className="task-list-title">{task.title}</span>
                                        <span className="task-list-meta">
                                            Priority {task.priority ?? 0} · Updated {formatDate(task.updatedAt || task.createdAt)}
                                        </span>
                                        {task.integrity?.valid === false && (
                                            <span className="task-integrity-list-warning">
                                                Stored result is not verified as successfully completed.
                                            </span>
                                        )}
                                        {ACTIVE_STATUSES.has(task.status) && Number(task.progress) > 0 && (
                                            <span className="task-list-progress" aria-label={`${task.progress}% complete`}>
                                                <span style={{ width: `${Math.min(100, task.progress)}%` }} />
                                            </span>
                                        )}
                                    </button>

                                    <div className="task-list-actions">
                                        <TaskStatus task={task} />

                                        {!TERMINAL_STATUSES.has(task.status) && task.status !== "running" && (
                                            <button
                                                type="button"
                                                className="task-icon-button"
                                                title="Bewerken"
                                                aria-label={`Bewerk ${task.title}`}
                                                onClick={() => {
                                                    setSelectedTask(task);
                                                    setSelectedId(task.id);
                                                    openEdit(task);
                                                }}
                                            >
                                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                                    <path d="M12 20h9" />
                                                    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z" />
                                                </svg>
                                            </button>
                                        )}

                                        {["failed", "execution_failed"].includes(task.status) && (
                                            <button
                                                type="button"
                                                className="task-icon-button"
                                                title="Opnieuw starten"
                                                aria-label={`Herstart ${task.title}`}
                                                disabled={actionLoading}
                                                onClick={async () => {
                                                    setSelectedTask(task);
                                                    setSelectedId(task.id);
                                                    setActionError("");
                                                    setActionLoading(true);
                                                    try {
                                                        const updated = await retryTask(task.id);
                                                        setSelectedTask(updated);
                                                        setTasks(current => current.map(item =>
                                                            item.id === updated.id ? updated : item
                                                        ));
                                                        await refreshTasks();
                                                    } catch (retryError) {
                                                        setActionError(retryError.message);
                                                    } finally {
                                                        setActionLoading(false);
                                                    }
                                                }}
                                            >
                                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                                    <path d="M20 7v5h-5" />
                                                    <path d="M4 17v-5h5" />
                                                    <path d="M5.6 9a7 7 0 0 1 11.6-2L20 12" />
                                                    <path d="M4 12l2.8 5a7 7 0 0 0 11.6-2" />
                                                </svg>
                                            </button>
                                        )}

                                        {!(
                                            task.status === "running" &&
                                            task.leaseExpiresAt &&
                                            new Date(task.leaseExpiresAt) > new Date()
                                        ) && (
                                            <button
                                                type="button"
                                                className="task-icon-button task-icon-delete"
                                                title="Verwijderen"
                                                aria-label={`Verwijder ${task.title}`}
                                                onClick={() => {
                                                    setSelectedTask(task);
                                                    setSelectedId(task.id);
                                                    setDeleteOpen(true);
                                                }}
                                            >
                                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                                    <path d="M3 6h18" />
                                                    <path d="M8 6V4h8v2" />
                                                    <path d="m19 6-1 14H6L5 6" />
                                                    <path d="M10 11v5M14 11v5" />
                                                </svg>
                                            </button>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                        )}
                    </section>

                    <section className="tasks-panel task-details-panel">
                        <div className="tasks-panel-heading">
                            <div>
                                <h2>Task details</h2>
                                <p>{displayedTask ? "Progress refreshes automatically every 10 seconds." : "Select a task to view its details."}</p>
                            </div>
                            {displayedTask && (
                                <button
                                    className="tasks-text-button"
                                    type="button"
                                    onClick={() => refreshSelectedTask(displayedTask.id)}
                                >
                                    Refresh details
                                </button>
                            )}
                        </div>

                        {!displayedTask ? <p className="tasks-empty">No task selected.</p> : (
                            <>
                                <div className="task-detail-heading">
                                    <div>
                                        <h3>{displayedTask.title}</h3>
                                        <TaskStatus task={displayedTask} />
                                    </div>
                                    <span className="task-progress-label">{progress}% complete</span>
                                </div>
                                {displayedTask.integrity?.valid === false && (
                                    <div className="task-integrity-warning" role="alert">
                                        <strong>Integrity unverified</strong>
                                        <p>{getTaskStatusPresentation(displayedTask).warning}</p>
                                        {typeof displayedTask.integrity.error === "string" && displayedTask.integrity.error && (
                                            <p>Validation detail: {displayedTask.integrity.error}</p>
                                        )}
                                    </div>
                                )}
                                <div className="task-progress-track" role="progressbar" aria-label="Task progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow={progress}>
                                    <span style={{ width: `${progress}%` }} />
                                </div>
                                <p className="task-description">{displayedTask.description}</p>
                                {displayedTask.plan?.taskClassification?.category && (
                                    <p className="task-classification">
                                        Detected task category: <strong>{displayStatus(displayedTask.plan.taskClassification.category)}</strong>
                                        <span> · Automatic classification is a planning hint, not a restriction.</span>
                                    </p>
                                )}
                                <div className="task-metadata">
                                    <span>Priority <strong>{displayedTask.priority ?? 0}</strong></span>
                                    <span>Automatic execution <strong>{displayedTask.autoRun ? "Enabled" : "Off"}</strong></span>
                                    <span>Human approval <strong>{displayedTask.requiresApproval ? (displayedTask.approvalStatus === "approved" ? "Approved" : "Required") : "Not required"}</strong></span>
                                    <span>Attempts <strong>{displayedTask.attempts ?? 0}/{displayedTask.maxAttempts ?? 3}</strong></span>
                                    <span>Created <strong>{formatDate(displayedTask.createdAt)}</strong></span>
                                    <span>Updated <strong>{formatDate(displayedTask.updatedAt)}</strong></span>
                                </div>

                                <div className="task-actions">
                                    <>
                                        {["queued", "planning_failed"].includes(displayedTask.status) && (
                                            <button className="task-action-button task-action-plan" type="button" onClick={handlePlan} disabled={actionLoading}>
                                                {actionLoading ? "Planning…" : "Create plan"}
                                            </button>
                                        )}
                                        {displayedTask.status === "planning" && <span className="task-action-note">The agent is creating a plan…</span>}
                                        {displayedTask.status === "awaiting_approval" && displayedTask.requiresApproval && displayedTask.approvalStatus !== "approved" && (
                                            <button className="task-action-button task-action-execute" type="button" onClick={handleApprove} disabled={actionLoading}>
                                                {actionLoading ? "Approving…" : "Approve task"}
                                            </button>
                                        )}
                                        {displayedTask.status === "planned" && (
                                            <button className="task-action-button task-action-execute" type="button" onClick={handleExecute} disabled={actionLoading}>
                                                {actionLoading ? "Starting…" : "Start execution"}
                                            </button>
                                        )}
                                        {[`failed`, `execution_failed`].includes(displayedTask.status) && (
                                            <button
                                                className="task-action-button task-action-retry"
                                                type="button"
                                                onClick={handleRetry}
                                                disabled={actionLoading}
                                            >
                                                {actionLoading ? "Herstarten…" : "Opnieuw proberen"}
                                            </button>
                                        )}
                                        {!TERMINAL_STATUSES.has(displayedTask.status) && (
                                            <button
                                                className="task-action-button task-action-edit"
                                                type="button"
                                                onClick={() => openEdit(displayedTask)}
                                                disabled={actionLoading || displayedTask.status === "running"}
                                            >
                                                Bewerken
                                            </button>
                                        )}
                                        {ACTIVE_STATUSES.has(displayedTask.status) && (
                                            <button
                                                className="task-action-button task-action-cancel"
                                                type="button"
                                                onClick={() => { setCancelOpen(true); }}
                                                disabled={actionLoading}
                                            >
                                                Annuleren
                                            </button>
                                        )}
                                        {!(
                                            displayedTask.status === "running" &&
                                            displayedTask.leaseExpiresAt &&
                                            new Date(displayedTask.leaseExpiresAt) > new Date()
                                        ) && (
                                            <button
                                                className="task-action-button task-action-delete"
                                                type="button"
                                                onClick={() => { setDeleteOpen(true); }}
                                                disabled={actionLoading}
                                            >
                                                Verwijderen
                                            </button>
                                        )}
                                    </>
                                </div>

                                {actionError && <p className="error-message" role="alert">{actionError}</p>}

                                {displayedTask.error && (
                                    <div className="task-error-block">
                                        <h4>Task error</h4>
                                        <p>{displayedTask.error}</p>
                                    </div>
                                )}

                                {displayedTask.result != null && (
                                    report ? (
                                        <section className="task-final-report" aria-label="Final task report">
                                            <div className="task-report-heading">
                                                <div>
                                                    <h4>Final report</h4>
                                                    <span>{report.provider && report.model
                                                        ? `Prepared with ${report.provider} · ${report.model}`
                                                        : "Prepared from stored step results"}</span>
                                                </div>
                                                <button
                                                    type="button"
                                                    className="task-report-export"
                                                    onClick={() => downloadTaskReport(report, displayedTask.title)}
                                                >
                                                    Export Markdown
                                                </button>
                                            </div>
                                            <section>
                                                <h5>Summary</h5>
                                                <p>{typeof report.summary === "string" && report.summary.trim() ? report.summary : "No summary is available in this stored report."}</p>
                                            </section>
                                            {findings.length > 0 && <section><h5>Findings</h5>{renderClaimList("findings", findings)}</section>}
                                            {comparisons.length > 0 && <section><h5>Comparisons</h5>{renderClaimList("comparisons", comparisons)}</section>}
                                            {conclusions.length > 0 && <section><h5>Conclusions</h5>{renderClaimList("conclusions", conclusions)}</section>}
                                            {missingInformation.length > 0 && <section className="task-report-missing"><h5>Missing information</h5><ul>{missingInformation.map((item, index) => <li key={index}>{item}</li>)}</ul></section>}
                                            {collectSources(report.stepResults).length > 0 && <section><h5>Sources in stored step results</h5><ul className="task-report-sources">{collectSources(report.stepResults).map(source => <li key={source}><a href={source} target="_blank" rel="noreferrer">{source}</a></li>)}</ul></section>}
                                            <details className="task-raw-json"><summary>Original task result JSON</summary><pre>{formatJson(report)}</pre></details>
                                        </section>
                                    ) : (
                                        <div className="task-integrity-warning" role="status">
                                            Stored result is not displayed because its integrity is unverified or its report format is unsupported.
                                        </div>
                                    )
                                )}

                                {Array.isArray(displayedTask.attachments) && displayedTask.attachments.length > 0 && (
                                    <section className="task-attachments">
                                        <h4>Attached documents</h4>
                                        <ul>{displayedTask.attachments.map(file => <li key={file.id}>{file.name}</li>)}</ul>
                                    </section>
                                )}
                                <div className="task-steps-heading">
                                    <h4>Plan steps</h4>
                                    <span>{steps.length} {steps.length === 1 ? "step" : "steps"}</span>
                                </div>
                                {steps.length === 0 ? <p className="tasks-empty">The worker has not created a plan yet.</p> : (
                                    <ol className="task-steps-list">
                                        {steps.map(step => (
                                            <li className="task-step" key={step.id}>
                                                <div className="task-step-heading">
                                                    <span className="task-step-number">{step.stepNumber}</span>
                                                    <div className="task-step-title">
                                                        <h5>{step.title}</h5>
                                                        <span>{step.toolName || "No tool"}</span>
                                                    </div>
                                                    <StatusBadge status={step.status} />
                                                </div>
                                                <p className="task-step-description">{step.description}</p>
                                                {Array.isArray(step.dependsOn) && step.dependsOn.length > 0 && (
                                                    <p className="task-step-dependencies">
                                                        Depends on step{step.dependsOn.length > 1 ? "s" : ""}: {step.dependsOn.join(", ")}
                                                    </p>
                                                )}
                                                <p className="task-step-attempts">Attempts {step.attempts ?? 0}/{step.maxAttempts ?? 3}</p>
                                                {step.error && <p className="task-error-inline">{step.error}</p>}
                                                {step.output != null && (
                                                    <details className="task-output-block">
                                                        <summary>Step result · original JSON</summary>
                                                        <pre>{formatJson(step.output)}</pre>
                                                    </details>
                                                )}
                                            </li>
                                        ))}
                                    </ol>
                                )}
                            </>
                        )}
                    </section>
                </section>

                <aside className="tasks-panel create-task-panel">
                    <div className="tasks-panel-heading">
                        <div>
                            <h2>Give the agent an assignment</h2>
                            <p>Describe the result you want. The agent will classify the task and prepare a step-by-step plan.</p>
                        </div>
                    </div>
                    <form className="task-form" onSubmit={handleSubmit}>
                        <label htmlFor="task-title">Title (optional)</label>
                        <input
                            id="task-title"
                            name="title"
                            maxLength="160"
                            value={title}
                            onChange={event => setTitle(event.target.value)}
                            placeholder="Optional short title"
                        />

                        <label htmlFor="task-description">Description</label>
                        <textarea
                            id="task-description"
                            name="description"
                            maxLength="10000"
                            minLength="1"
                            required
                            rows="6"
                            value={description}
                            onChange={event => setDescription(event.target.value)}
                            placeholder="Describe what you want the agent to do and what a useful result should contain. It can be research, planning, analysis, or another supported task."
                        />

                        <label htmlFor="task-files">Documents and images (optional)</label>
                        <input id="task-files" name="files" type="file" multiple
                            accept=".txt,.md,.csv,.json,.pdf,.docx,.xlsx,.jpg,.jpeg,.png,.webp,text/plain,text/markdown,text/csv,application/json,application/pdf,image/jpeg,image/png,image/webp,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                            onChange={event => {
                                const files = Array.from(event.target.files || []);
                                if (files.some(file => !/\.(txt|md|csv|json|pdf|docx|xlsx|jpe?g|png|webp)$/i.test(file.name))) {
                                    setFormError("Supported: TXT, MD, CSV, JSON, PDF, DOCX, XLSX, JPG, PNG and WebP.");
                                    setSelectedFiles([]);
                                    event.target.value = "";
                                    return;
                                }
                                if (files.length + selectedProjectDocumentIds.length > 5) {
                                    setFormError("A task can use no more than 5 uploaded and saved documents combined.");
                                    setSelectedFiles([]);
                                    event.target.value = "";
                                    return;
                                }
                                const oversized = files.find(file => file.size > 500 * 1024);
                                if (oversized) {
                                    setFormError(`${oversized.name} exceeds the 500 KB upload limit.`);
                                    setSelectedFiles([]);
                                    event.target.value = "";
                                    return;
                                }
                                if (files.reduce((total, file) => total + file.size, 0) > 700 * 1024) {
                                    setFormError("All selected files together must stay under 700 KB.");
                                    setSelectedFiles([]);
                                    event.target.value = "";
                                    return;
                                }
                                setFormError("");
                                setSelectedFiles(files);
                            }}
                        />
                        <p className="task-form-note">Supported: TXT, Markdown, CSV, JSON, PDF, Word (DOCX), Excel (XLSX), JPG, PNG and WebP. Images are processed with OCR (English and Dutch). Maximum 5 files, 500 KB per file; extracted text is limited to 20,000 characters per file.</p>
                        {selectedFiles.length > 0 && <ul className="task-attachment-preview">
                            {selectedFiles.map(file => <li key={file.name}>{file.name} · {Math.ceil(file.size / 1024)} KB</li>)}
                        </ul>}

                        {projects.length > 0 && <>
                            <label htmlFor="task-project">Project workspace (optional)</label>
                            <select id="task-project" value={projectId} onChange={event => { setProjectDocuments([]); setSelectedProjectDocumentIds([]); setProjectId(event.target.value); }}>
                                <option value="">No project</option>
                                {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                            </select>
                        </>}
                        {projectId && projectDocuments.length > 0 && <>
                            <label htmlFor="task-project-documents">Use saved project documents (optional)</label>
                            <select
                                id="task-project-documents"
                                multiple
                                value={selectedProjectDocumentIds}
                                onChange={event => {
                                    const selected = Array.from(event.target.selectedOptions, option => option.value);
                                    if (selected.length + selectedFiles.length > 5) {
                                        setFormError("A task can use no more than 5 uploaded and saved documents combined.");
                                        return;
                                    }
                                    setFormError("");
                                    setSelectedProjectDocumentIds(selected);
                                }}
                                size={Math.min(5, Math.max(2, projectDocuments.length))}
                            >
                                {projectDocuments.map(document => (
                                    <option key={document.id} value={document.id}>{document.name}</option>
                                ))}
                            </select>
                            <p className="task-form-note">Select one or more files already stored in this project. Their extracted text is attached to this task; the original upload is not copied.</p>
                        </>}

                        <label htmlFor="task-priority">Priority</label>
                        <select id="task-priority" name="priority" value={priority} onChange={event => setPriority(event.target.value)}>
                            {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(value => (
                                <option key={value} value={value}>{value}{value === 10 ? " · Highest" : value === 0 ? " · Normal" : ""}</option>
                            ))}
                        </select>

                        <label className="task-auto-run-option">
                            <input type="checkbox" checked={autoRun} onChange={event => setAutoRun(event.target.checked)} />
                            Automatically run this task when the cloud worker is enabled
                        </label>
                        <p className="task-form-note">Automatic execution is opt-in. The worker only processes tasks with this setting enabled; creating a task never starts execution immediately.</p>
                        <label className="task-auto-run-option">
                            <input type="checkbox" checked={requiresApproval} onChange={event => setRequiresApproval(event.target.checked)} />
                            Require my approval after the plan is created
                        </label>
                        <p className="task-form-note">The agent will prepare its plan but cannot execute it until you approve it. Approval does not start the worker; automatic execution remains separately opt-in.</p>
                        {formError && <p className="error-message" role="alert">{formError}</p>}
                        <button className="task-submit-button" type="submit" disabled={saving}>
                            {saving ? "Creating…" : "Create task"}
                        </button>
                        <p className="task-form-note">Leave the title empty to generate it from your instruction. Creating a task does not start execution; review the plan before choosing Start execution.</p>
                    </form>
                </aside>
            </div>
        {editOpen && (
            <div className="task-dialog-overlay" role="dialog" aria-modal="true" aria-label="Bewerk taak">
                <div className="task-dialog">
                    <div className="task-dialog-heading">
                        <h3>Taak bewerken</h3>
                        <button className="task-dialog-close" type="button" onClick={() => setEditOpen(false)}>×</button>
                    </div>
                    <form className="task-edit-form" onSubmit={event => { event.preventDefault(); handleUpdate(); }}>
                        <label htmlFor="edit-title">Titel</label>
                        <input
                            id="edit-title"
                            maxLength="160"
                            required
                            value={editTitle}
                            onChange={event => setEditTitle(event.target.value)}
                            placeholder="Titel van de taak"
                        />

                        <label htmlFor="edit-description">Beschrijving</label>
                        <textarea
                            id="edit-description"
                            maxLength="10000"
                            minLength="1"
                            required
                            rows="6"
                            value={editDescription}
                            onChange={event => setEditDescription(event.target.value)}
                            placeholder="Beschrijf de taak en het gewenste resultaat."
                        />

                        {projects.length > 0 && <>
                            <label htmlFor="edit-project">Projectwerkruimte</label>
                            <select id="edit-project" value={editProjectId} onChange={event => setEditProjectId(event.target.value)}>
                                <option value="">Geen project</option>
                                {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                            </select>
                        </>}

                        <label className="task-auto-run-option">
                            <input type="checkbox" checked={editAutoRun} onChange={event => setEditAutoRun(event.target.checked)} />
                            Automatically run this task when the cloud worker is enabled
                        </label>

                        <label className="task-auto-run-option">
                            <input type="checkbox" checked={editRequiresApproval} onChange={event => setEditRequiresApproval(event.target.checked)} />
                            Require my approval before execution
                        </label>

                        <label htmlFor="edit-priority">Prioriteit (0-10)</label>
                        <select id="edit-priority" value={editPriority} onChange={event => setEditPriority(event.target.value)}>
                            {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(value => (
                                <option key={value} value={value}>{value}{value === 10 ? " · Hoogst" : value === 0 ? " · Normaal" : ""}</option>
                            ))}
                        </select>

                        {actionError && <p className="error-message" role="alert">{actionError}</p>}

                        <div className="task-dialog-actions">
                            <button type="button" className="task-dialog-cancel" onClick={() => setEditOpen(false)}>Annuleren</button>
                            <button type="submit" className="task-dialog-save" disabled={actionLoading}>
                                {actionLoading ? "Opslaan…" : "Opslaan"}
                            </button>
                        </div>
                    </form>
                </div>
            </div>
        )}

        {cancelOpen && displayedTask && (
            <div className="task-dialog-overlay" role="dialog" aria-modal="true" aria-label="Annuleer taak">
                <div className="task-dialog task-dialog-confirm">
                    <div className="task-dialog-heading">
                        <h3>Taak annuleren</h3>
                        <button className="task-dialog-close" type="button" onClick={() => setCancelOpen(false)}>×</button>
                    </div>
                    <p>Weet u zeker dat u de taak <strong>{displayedTask.title}</strong> wilt annuleren? Lopende stappen worden gestopt.</p>
                    <div className="task-dialog-actions">
                        <button type="button" className="task-dialog-cancel" onClick={() => setCancelOpen(false)}>Nee</button>
                        <button type="button" className="task-dialog-confirm" onClick={handleCancel} disabled={actionLoading}>
                            {actionLoading ? "Annuleren…" : "Ja, annuleren"}
                        </button>
                    </div>
                </div>
            </div>
        )}

        {deleteOpen && displayedTask && (
            <div className="task-dialog-overlay" role="dialog" aria-modal="true" aria-label="Verwijder taak">
                <div className="task-dialog task-dialog-confirm">
                    <div className="task-dialog-heading">
                        <h3>Taak verwijderen</h3>
                        <button className="task-dialog-close" type="button" onClick={() => setDeleteOpen(false)}>×</button>
                    </div>
                    <p>Weet u zeker dat u de taak <strong>{displayedTask.title}</strong> en alle bijbehorende stappen wilt verwijderen? Dit kan niet ongedaan worden gemaakt.</p>
                    <div className="task-dialog-actions">
                        <button type="button" className="task-dialog-cancel" onClick={() => setDeleteOpen(false)}>Nee</button>
                        <button type="button" className="task-dialog-confirm" onClick={handleDelete} disabled={actionLoading}>
                            {actionLoading ? "Verwijderen…" : "Ja, verwijderen"}
                        </button>
                    </div>
                </div>
            </div>
        )}

        </main>
    );
}

export default Tasks;