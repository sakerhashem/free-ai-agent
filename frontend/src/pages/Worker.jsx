import { useCallback, useEffect, useState } from "react";
import { getWorkerReadiness, getWorkerStatus } from "../services/workerService";

const STATUS_LABELS = {
    queued: "Queued",
    planning_failed: "Planning failed",
    planned: "Planned",
    execution_failed: "Execution failed",
    awaiting_approval: "Awaiting approval",
    planning: "Planning",
    running: "Running",
    completed: "Completed",
    failed: "Failed",
    cancelled: "Cancelled"
};

function formatDate(value) {
    if (!value) return "No heartbeat received";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString();
}

export default function Worker() {
    const [status, setStatus] = useState(null);
    const [readiness, setReadiness] = useState(null);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState("");

    const refresh = useCallback(async (manual = false) => {
        if (manual) setRefreshing(true);
        try {
            const [latest, latestReadiness] = await Promise.all([getWorkerStatus(), getWorkerReadiness()]);
            setStatus(latest);
            setReadiness(latestReadiness);
            setError("");
        } catch (requestError) {
            setError(requestError.message);
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, []);

    useEffect(() => {
        const initialRefresh = window.setTimeout(() => refresh(), 0);
        const timer = window.setInterval(() => refresh(), 15000);
        return () => {
            window.clearTimeout(initialRefresh);
            window.clearInterval(timer);
        };
    }, [refresh]);

    const queue = status?.queue;
    const counts = queue?.automaticTasksByStatus || {};

    return (
        <main className="worker-page">
            <header className="worker-header">
                <div>
                    <p className="tasks-eyebrow">AUTONOMOUS TASK ENGINE</p>
                    <h1>Worker monitoring</h1>
                    <p>Live health and queue overview. This page does not start or control workers.</p>
                </div>
                <button className="refresh-button" type="button" onClick={() => refresh(true)} disabled={refreshing}>
                    {refreshing ? "Refreshing…" : "Refresh status"}
                </button>
            </header>

            {error && <p className="error-message" role="alert">{error}</p>}
            {loading && !status ? (
                <section className="worker-panel"><p>Loading worker status…</p></section>
            ) : status ? (
                <>
                    <section className="worker-panel worker-queue-panel">
                        <div className="worker-section-heading">
                            <div>
                                <h2>Operational readiness</h2>
                                <p>{readiness?.ready ? "Core prerequisites passed." : "One or more prerequisites need attention."}</p>
                            </div>
                            <strong>{readiness?.ready ? "Ready" : "Not ready"}</strong>
                        </div>
                        <div className="worker-queue-grid">
                            {(readiness?.checks || []).map(check => (
                                <div className="worker-queue-item" key={check.id}>
                                    <span>{check.label}: {check.message}</span>
                                    <strong>{check.status === "passed" ? "OK" : check.status === "enabled" ? "On" : check.status === "disabled" ? "Off" : "!"}</strong>
                                </div>
                            ))}
                        </div>
                        {readiness?.configuration?.issues?.length > 0 && (
                            <ul className="error-message">
                                {readiness.configuration.issues.map(issue => <li key={issue.key}>{issue.message}</li>)}
                            </ul>
                        )}
                        <p className="worker-safety-note">Readiness checks are diagnostic only. They do not start a worker, change settings, or execute tasks. Embedded activation remains controlled by the server environment.</p>
                    </section>

                    <section className="worker-overview">
                        <article className="worker-panel worker-status-panel">
                            <span className={status.online ? "worker-indicator online" : "worker-indicator offline"} />
                            <div>
                                <span className="worker-label">Cloud worker</span>
                                <strong>{status.online ? "Online" : "Offline"}</strong>
                                <small>{status.workerCount} active worker instance(s)</small>
                            </div>
                        </article>
                        <article className="worker-panel">
                            <span className="worker-label">Active tasks</span>
                            <strong className="worker-metric">{status.activeTaskCount}</strong>
                            <small>Currently claimed by live workers</small>
                        </article>
                        <article className="worker-panel">
                            <span className="worker-label">Ready to run</span>
                            <strong className="worker-metric">{queue?.dueAutomaticTaskCount ?? 0}</strong>
                            <small>Explicitly opted-in tasks that are due</small>
                        </article>
                        <article className="worker-panel">
                            <span className="worker-label">Automatic tasks</span>
                            <strong className="worker-metric">{queue?.totalAutomaticTasks ?? 0}</strong>
                            <small>Tasks with automatic execution enabled</small>
                        </article>
                    </section>

                    <section className="worker-panel worker-queue-panel">
                        <div className="worker-section-heading">
                            <div><h2>Automatic task queue</h2><p>Only tasks with automatic execution enabled are included.</p></div>
                        </div>
                        <div className="worker-queue-grid">
                            {Object.entries(STATUS_LABELS).map(([key, label]) => (
                                <div className="worker-queue-item" key={key}>
                                    <span>{label}</span>
                                    <strong>{counts[key] ?? 0}</strong>
                                </div>
                            ))}
                        </div>
                    </section>

                    <section className="worker-panel worker-meta">
                        <h2>Heartbeat</h2>
                        <p><strong>Last heartbeat:</strong> {formatDate(status.lastHeartbeatAt)}</p>
                        <p><strong>Checked:</strong> {formatDate(status.checkedAt)}</p>
                        <p className="worker-safety-note">Monitoring only. The worker remains disabled until separately configured and explicitly authorized.</p>
                    </section>
                </>
            ) : (
                <section className="worker-panel"><p>Worker status is not available. {error}</p></section>
            )}
        </main>
    );
}
