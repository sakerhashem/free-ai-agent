import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { getTasks } from "../services/taskService";
import { getTaskStatusPresentation } from "../components/taskStatus";

const ACTIVE = new Set(["queued", "planning", "planned", "running", "execution_failed", "planning_failed", "awaiting_approval"]);
const NEEDS_ATTENTION = new Set(["execution_failed", "planning_failed", "awaiting_approval"]);

function formatDate(value) {
    if (!value) return "Not scheduled";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function Metric({ label, value, detail, tone = "" }) {
    return (
        <article className={`agent-metric ${tone}`}>
            <span>{label}</span>
            <strong>{value}</strong>
            <small>{detail}</small>
        </article>
    );
}

function AgentOverview() {
    const [tasks, setTasks] = useState([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState("");
    const [lastUpdated, setLastUpdated] = useState(null);

    const refresh = useCallback(async (silent = false) => {
        if (!silent) setRefreshing(true);
        try {
            const result = await getTasks();
            setTasks(Array.isArray(result) ? result : []);
            setError("");
            setLastUpdated(new Date());
        } catch (requestError) {
            setError(requestError.message || "Could not load agent tasks.");
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, []);

    useEffect(() => {
        let active = true;
        getTasks()
            .then(result => {
                if (!active) return;
                setTasks(Array.isArray(result) ? result : []);
                setError("");
                setLastUpdated(new Date());
            })
            .catch(requestError => {
                if (active) setError(requestError.message || "Could not load agent tasks.");
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        const timer = window.setInterval(() => refresh(true), 15000);
        return () => {
            active = false;
            window.clearInterval(timer);
        };
    }, [refresh]);

    const metrics = useMemo(() => {
        const total = tasks.length;
        const active = tasks.filter(task => ACTIVE.has(task.status)).length;
        const attention = tasks.filter(task => NEEDS_ATTENTION.has(task.status)).length;
        const completed = tasks.filter(task => task.status === "completed" && task.integrity?.valid !== false).length;
        return { total, active, attention, completed };
    }, [tasks]);

    const recentTasks = useMemo(() => [...tasks]
        .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0))
        .slice(0, 8), [tasks]);

    if (loading) {
        return <main className="agent-overview-page"><p className="agent-muted">Loading your agent workspace…</p></main>;
    }

    return (
        <main className="agent-overview-page">
            <header className="agent-overview-header">
                <div>
                    <p className="agent-eyebrow">AUTONOMOUS WORKSPACE</p>
                    <h1>Agent overview</h1>
                    <p>Monitor plans, execution progress and tasks that need your attention.</p>
                </div>
                <div className="agent-header-actions">
                    <span className="agent-updated">Updated {lastUpdated ? lastUpdated.toLocaleTimeString() : "—"} · refreshes every 15s</span>
                    <button type="button" className="refresh-button" onClick={() => refresh()} disabled={refreshing}>
                        {refreshing ? "Refreshing…" : "Refresh"}
                    </button>
                    <Link className="agent-primary-link" to="/tasks">+ New task</Link>
                </div>
            </header>

            {error && <div className="error-message" role="alert">{error}</div>}

            <section className="agent-metrics" aria-label="Task statistics">
                <Metric label="All tasks" value={metrics.total} detail="Saved in your workspace" />
                <Metric label="Active" value={metrics.active} detail="Queued, planned or running" tone="blue" />
                <Metric label="Needs attention" value={metrics.attention} detail="Approval or retry may be needed" tone="amber" />
                <Metric label="Completed" value={metrics.completed} detail="Integrity checks passed" tone="green" />
            </section>

            <section className="agent-workspace-panel">
                <div className="agent-section-heading">
                    <div>
                        <h2>Recent tasks</h2>
                        <p>Latest activity across your autonomous tasks.</p>
                    </div>
                    <Link to="/tasks">Open task manager →</Link>
                </div>

                {recentTasks.length === 0 ? (
                    <div className="agent-empty">
                        <span className="agent-empty-icon">✦</span>
                        <h3>Your agent workspace is ready</h3>
                        <p>Create a task with a clear goal. The agent will prepare a plan for you to review.</p>
                        <Link className="agent-primary-link" to="/tasks">Create your first task</Link>
                    </div>
                ) : (
                    <div className="agent-task-list">
                        {recentTasks.map(task => {
                            const status = getTaskStatusPresentation(task);
                            const steps = Array.isArray(task.steps) ? task.steps : [];
                            const completedSteps = steps.filter(step => step.status === "completed").length;
                            const progress = Math.max(0, Math.min(100, Number(task.progress) || 0));
                            return (
                                <article className="agent-task-row" key={task.id}>
                                    <div className="agent-task-main">
                                        <div className="agent-task-title-line">
                                            <h3>{task.title || "Untitled task"}</h3>
                                            <span className={`task-status task-status-${status.className}`}>{status.label}</span>
                                        </div>
                                        <p>{task.description || "No task description provided."}</p>
                                        <div className="agent-task-meta">
                                            <span>{steps.length ? `${completedSteps}/${steps.length} steps completed` : "Plan not available yet"}</span>
                                            <span>Updated {formatDate(task.updatedAt || task.createdAt)}</span>
                                            {task.autoRun && <span className="agent-auto-tag">Auto-run enabled</span>}
                                        </div>
                                        {steps.length > 0 && (
                                            <div className="agent-progress-track" role="progressbar" aria-label={`Progress for ${task.title}`} aria-valuenow={progress} aria-valuemin="0" aria-valuemax="100">
                                                <span style={{ width: `${progress}%` }} />
                                            </div>
                                        )}
                                        {status.warning && <p className="agent-integrity-warning">{status.warning}</p>}
                                        {task.error && <p className="agent-task-error">{task.error}</p>}
                                    </div>
                                    <Link className="agent-task-open" to="/tasks" state={{ taskId: task.id }}>Manage task <span aria-hidden="true">→</span></Link>
                                </article>
                            );
                        })}
                    </div>
                )}
            </section>

            <section className="agent-safety-panel">
                <div>
                    <strong>Execution remains under your control</strong>
                    <p>Creating a task does not start it. Automatic execution is opt-in, and approvals remain separate from worker availability.</p>
                </div>
                <Link to="/worker">Worker status →</Link>
            </section>
        </main>
    );
}

export default AgentOverview;
