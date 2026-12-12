
import { useEffect, useState } from "react";
import StatsCards from "../components/StatsCards";
import ModelTable from "../components/ModelTable";

import {
    getModelStats,
    getModels,
    refreshModels,
    getBenchmarkHistory,
    getBenchmarkTrends
} from "../services/modelService";

const CATEGORIES = ["coding", "reasoning", "general"];

function formatDate(date) {
    if (!date) return "Unknown";

    const parsedDate = new Date(date);

    return Number.isNaN(parsedDate.getTime())
        ? "Unknown"
        : parsedDate.toLocaleString();
}

function formatScore(score) {
    return score != null && Number.isFinite(Number(score))
        ? `${Number(score).toFixed(1)}/100`
        : "N/A";
}

function formatDuration(durationMs) {
    if (durationMs == null || !Number.isFinite(Number(durationMs))) {
        return "Unknown";
    }

    return `${(Number(durationMs) / 1000).toFixed(1)} seconds`;
}

function Dashboard() {
    const [stats, setStats] = useState(null);
    const [models, setModels] = useState([]);
    const [benchmarkHistory, setBenchmarkHistory] = useState([]);
    const [benchmarkTrends, setBenchmarkTrends] = useState([]);

    const [statsLoading, setStatsLoading] = useState(true);
    const [modelsLoading, setModelsLoading] = useState(true);
    const [benchmarkLoading, setBenchmarkLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);

    const [statsError, setStatsError] = useState("");
    const [modelsError, setModelsError] = useState("");
    const [benchmarkError, setBenchmarkError] = useState("");
    const [refreshError, setRefreshError] = useState("");

    const [searchTerm, setSearchTerm] = useState("");
    const [selectedProvider, setSelectedProvider] = useState("all");

    useEffect(() => {
        fetchStats();
        fetchModels();
        fetchBenchmarkData();
    }, []);

    async function fetchStats() {
        try {
            setStatsError("");
            const data = await getModelStats();
            setStats(data);
        } catch (error) {
            setStatsError(error.message);
        } finally {
            setStatsLoading(false);
        }
    }

    async function fetchModels() {
        try {
            setModelsError("");
            const data = await getModels();
            setModels(data);
        } catch (error) {
            setModelsError(error.message);
        } finally {
            setModelsLoading(false);
        }
    }

    async function fetchBenchmarkData() {
        try {
            setBenchmarkError("");

            const [history, trends] = await Promise.all([
                getBenchmarkHistory(),
                getBenchmarkTrends()
            ]);

            setBenchmarkHistory(history);
            setBenchmarkTrends(trends);
        } catch (error) {
            setBenchmarkError(error.message);
        } finally {
            setBenchmarkLoading(false);
        }
    }

    async function handleRefresh() {
    try {
        setRefreshing(true);
        setRefreshError("");
        setModelsError("");
        setStatsError("");

        await refreshModels();

        await Promise.all([
            fetchStats(),
            fetchModels()
        ]);
    } catch (error) {
        setRefreshError(error.message || "Failed to refresh models.");
    } finally {
        setRefreshing(false);
    }
}

    const filteredModels = models.filter(model => {
        const search = searchTerm.toLowerCase();

        const matchesSearch =
            (model.provider || "").toLowerCase().includes(search) ||
            (model.name || "").toLowerCase().includes(search) ||
            (model.id || "").toLowerCase().includes(search);

        const matchesProvider =
            selectedProvider === "all" ||
            model.provider === selectedProvider;

        return matchesSearch && matchesProvider;
    });

    const providers = [
        ...new Set(models.map(model => model.provider))
    ];

    const latestRun = benchmarkHistory[0] || null;

    const groupedRankings = CATEGORIES.map(category => {
        const categoryModels = benchmarkTrends
            .filter(model => model.category === category)
            .sort(
                (a, b) =>
                    (b.overallScore ?? -1) -
                    (a.overallScore ?? -1)
            )
            .slice(0, 3);

        return {
            category,
            models: categoryModels
        };
    });

    return (
        <div className="dashboard">
            <header className="dashboard-header">
                <div>
                    <h1>AI Agent Dashboard</h1>
                    <p>Monitor and manage your free AI models.</p>
                </div>

                <button
                    className="refresh-button"
                    onClick={handleRefresh}
                    disabled={refreshing}
                >
                    {refreshing ? "Refreshing..." : "Refresh Models"}
                </button>

                {refreshError && (
                    <p className="error-message">{refreshError}</p>
                )}

            </header>

            <section className="dashboard-content">
                <h2>Overview</h2>

                {statsLoading && <p>Loading statistics...</p>}
                {statsError && (
                    <p className="error-message">{statsError}</p>
                )}

                {!statsLoading && stats && (
                    <StatsCards stats={stats} />
                )}

                <section className="dashboard-benchmarks">
                    <h2>Benchmark Overview</h2>

                    {benchmarkLoading && (
                        <p>Loading benchmark information...</p>
                    )}

                    {benchmarkError && (
                        <p className="error-message">
                            {benchmarkError}
                        </p>
                    )}

                    {!benchmarkLoading && !benchmarkError && (
                        <>
                            <div className="latest-benchmark-card">
                                <h3>Latest Benchmark Run</h3>

                                {latestRun ? (
                                    <>
                                        <p>
                                            <strong>Status:</strong>{" "}
                                            <span className={`benchmark-status ${latestRun.status || "unknown"}`}>
                                                {latestRun.status || "Unknown"}
                                            </span>
                                        </p>

                                        <p>
                                            <strong>Started:</strong>{" "}
                                            {formatDate(latestRun.startedAt)}
                                        </p>

                                        <p>
                                            <strong>Duration:</strong>{" "}
                                            {formatDuration(latestRun.durationMs)}
                                        </p>

                                        <p>
                                            <strong>Tests:</strong>{" "}
                                            {latestRun.successfulTests || 0}/
                                            {latestRun.totalTests || 0} successful
                                        </p>
                                    </>
                                ) : (
                                    <p>No benchmark runs available.</p>
                                )}
                            </div>

                            <h3>Top Models by Category</h3>

                            <div className="dashboard-ranking-grid">
                                {groupedRankings.map(({ category, models }) => (
                                    <div
                                        className="dashboard-ranking-card"
                                        key={category}
                                    >
                                        <h4>
                                            {category.charAt(0).toUpperCase() +
                                                category.slice(1)}
                                        </h4>

                                        {models.length === 0 ? (
                                            <p>No ranking data available.</p>
                                        ) : (
                                            models.map((model, index) => (
                                                <div
                                                    className="dashboard-ranking-item"
                                                    key={`${model.provider}-${model.model}`}
                                                >
                                                    <span>
                                                        #{index + 1}{" "}
                                                        {model.name || model.model}
                                                    </span>

                                                    <strong>
                                                        {formatScore(model.overallScore)}
                                                    </strong>
                                                </div>
                                            ))
                                        )}
                                    </div>
                                ))}
                            </div>
                        </>
                    )}
                </section>

                <div className="models-section">
                    <h2>Free AI Models</h2>

                    {modelsLoading && <p>Loading models...</p>}

                    {modelsError && (
                        <p className="error-message">{modelsError}</p>
                    )}

                    {!modelsLoading && !modelsError && (
                        <>
                            <div className="model-filters">
                                <input
                                    type="text"
                                    className="model-search"
                                    placeholder="Search models or providers..."
                                    value={searchTerm}
                                    onChange={event =>
                                        setSearchTerm(event.target.value)
                                    }
                                />

                                <select
                                    className="provider-filter"
                                    value={selectedProvider}
                                    onChange={event =>
                                        setSelectedProvider(event.target.value)
                                    }
                                >
                                    <option value="all">All Providers</option>

                                    {providers.map(provider => (
                                        <option key={provider} value={provider}>
                                            {provider}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <p className="model-count">
                                Showing {filteredModels.length} of {models.length} models
                            </p>

                            <ModelTable models={filteredModels} />
                        </>
                    )}
                </div>
            </section>
        </div>
    );
}

export default Dashboard;
