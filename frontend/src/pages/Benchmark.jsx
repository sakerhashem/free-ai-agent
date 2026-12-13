
import { useEffect, useState } from "react";
import {
    getBenchmarkHistory,
    getBenchmarkTrends,
    runBenchmark
} from "../services/modelService";

const CATEGORIES = ["coding", "reasoning", "general"];

function formatFreshness(ageInDays) {
    if (ageInDays == null || !Number.isFinite(Number(ageInDays))) {
        return "Unknown";
    }

    const days = Math.floor(Number(ageInDays));

    if (days === 0) return "Today";
    if (days === 1) return "1 day ago";

    return `${days} days ago`;
}

function formatMilliseconds(milliseconds, fallback = "N/A") {
    if (milliseconds == null || !Number.isFinite(Number(milliseconds))) {
        return fallback;
    }

    return `${(Number(milliseconds) / 1000).toFixed(2)} seconds`;
}

function Benchmark() {
    const [history, setHistory] = useState([]);
    const [trends, setTrends] = useState([]);
    const [loading, setLoading] = useState(true);
    const [running, setRunning] = useState(false);
    const [error, setError] = useState(null);
    const [message, setMessage] = useState(null);

    async function fetchBenchmarkData() {
        const [historyData, trendsData] = await Promise.all([
            getBenchmarkHistory(),
            getBenchmarkTrends()
        ]);

        setHistory(historyData);
        setTrends(trendsData);
    }

    useEffect(() => {
        async function loadData() {
            try {
                await fetchBenchmarkData();
                setError(null);
            } catch (error) {
                setError(error.message);
            } finally {
                setLoading(false);
            }
        }

        loadData();
    }, []);

    async function handleRunBenchmark() {
        try {
            setRunning(true);
            setError(null);
            setMessage(null);

            const result = await runBenchmark();

            await fetchBenchmarkData();

            setMessage(
                result.message ||
                `Benchmark completed successfully. ${result.successfulResults ?? 0}/${result.totalResults ?? 0} tests successful.`
            );
        } catch (error) {
            setError(error.message);
        } finally {
            setRunning(false);
        }
    }

    if (loading) {
        return <p>Loading benchmark data...</p>;
    }

    const totalTests = history.reduce(
        (total, run) => total + (run.totalTests || 0),
        0
    );

    const successfulTests = history.reduce(
        (total, run) => total + (run.successfulTests || 0),
        0
    );

    const failedTests = history.reduce(
        (total, run) => total + (run.failedTests || 0),
        0
    );

    const groupedRankings = CATEGORIES.map(category => {
        const models = trends
            .filter(trend => trend.category === category)
            .sort((a, b) => {
                return (b.overallScore ?? -1) - (a.overallScore ?? -1);
            });

        return { category, models };
    });

    function formatScore(score) {
        return Number.isFinite(score) ? `${score}/100` : "N/A";
    }

    function formatTrend(trend) {
        switch (trend) {
            case "improving":
                return "↑ Improving";
            case "declining":
                return "↓ Declining";
            case "stable":
                return "→ Stable";
            default:
                return "Insufficient data";
        }
    }

    return (
        <div className="benchmark-page">
            <h1>Benchmark Dashboard</h1>

            <section className="benchmark-controls">
                <button
                    className="run-benchmark-button"
                    onClick={handleRunBenchmark}
                    disabled={running}
                >
                    {running ? "Running Benchmark..." : "Run Benchmark"}
                </button>

                {running && (
                    <p className="benchmark-loading" role="status">
                        Benchmark is running. Please wait...
                    </p>
                )}

                {message && (
                    <p className="benchmark-success" role="status">
                        {message}
                    </p>
                )}

                {error && (
                    <p className="benchmark-error" role="alert">
                        {error}
                    </p>
                )}
            </section>

            <section className="benchmark-stats">
                <div className="benchmark-stat-card">
                    <h3>Total Runs</h3>
                    <p>{history.length}</p>
                </div>

                <div className="benchmark-stat-card">
                    <h3>Total Tests</h3>
                    <p>{totalTests}</p>
                </div>

                <div className="benchmark-stat-card">
                    <h3>Successful Tests</h3>
                    <p>{successfulTests}</p>
                </div>

                <div className="benchmark-stat-card">
                    <h3>Failed Tests</h3>
                    <p>{failedTests}</p>
                </div>
            </section>

            <section className="benchmark-rankings">
                <h2>Model Rankings</h2>

                {groupedRankings.map(({ category, models }) => (
                    <div className="benchmark-category" key={category}>
                        <h3>
                            {category.charAt(0).toUpperCase() + category.slice(1)}
                        </h3>

                        {models.length === 0 ? (
                            <p>No ranking data available.</p>
                        ) : (
                            <div className="benchmark-results">
                                {models.map((model, index) => (
                                    <div
                                        className="benchmark-result"
                                        key={`${model.provider}-${model.model}-${category}`}
                                    >
                                        <h4>
                                            #{index + 1} {model.provider} – {model.name || model.model}
                                        </h4>

                                        <p>Overall Score: {formatScore(model.overallScore)}</p>
                                        <p>Reliability: {formatScore(model.reliabilityScore)}</p>
                                        <p>Speed: {formatScore(model.speedScore)}</p>
                                        <p>Confidence: {formatScore(model.confidenceScore)}</p>
                                        <p><strong>Freshness:</strong> {formatFreshness(model.benchmarkAgeInDays)}</p>
                                        <p>Trend Score: {formatScore(model.trendScore)}</p>

                                        <p>Success Rate: {model.successRate ?? "N/A"}%</p>

                                        <p>
                                            Average Response Time:{" "}
                                            {formatMilliseconds(model.averageResponseTime)}
                                        </p>

                                        <p>
                                            Benchmark Age:{" "}
                                            {Number.isFinite(model.benchmarkAgeInDays)
                                                ? `${model.benchmarkAgeInDays.toFixed(1)} days`
                                                : "Unknown"}
                                        </p>

                                        <p>
                                            Benchmark Runs: {model.benchmarkRuns ?? "N/A"}
                                        </p>

                                        <p>
                                            Weighted Tests: {model.weightedTests != null
                                                ? Number(model.weightedTests).toFixed(2)
                                                : "N/A"}
                                        </p>

                                        <p>
                                            Performance Trend:{" "}
                                            <span className={`benchmark-trend ${
                                                model.successTrend?.replace("_", "-")
                                            }`}>
                                                {formatTrend(model.successTrend)}
                                            </span>
                                        </p>

                                        <p>
                                            Last Benchmarked:{" "}
                                            {model.lastBenchmarkedAt
                                                ? new Date(model.lastBenchmarkedAt).toLocaleString()
                                                : "Unknown"}
                                        </p>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                ))}
            </section>

            <section className="benchmark-history">
                <h2>Benchmark History</h2>

                {history.length === 0 ? (
                    <p>No benchmark history available.</p>
                ) : (
                    history.map(run => (
                        <div className="benchmark-run" key={run.id}>
                            <h3>
                                Benchmark Run –{" "}
                                {new Date(run.startedAt).toLocaleString()}
                            </h3>

                            <p>
                                <strong>Status:</strong>{" "}
                                <span className={`benchmark-status ${run.status || "unknown"}`}>
                                    {run.status || "Unknown"}
                                </span>
                            </p>

                            <p>
                                <strong>Duration:</strong>{" "}
                                {formatMilliseconds(run.durationMs, "Unknown")}
                            </p>

                            {run.error && (
                                <p className="benchmark-error">
                                    Error: {run.error}
                                </p>
                            )}

                            <p>
                                Tests: {run.successfulTests}/{run.totalTests} successful
                            </p>

                            <div className="benchmark-results">
                                {(run.results || []).map(result => (
                                    <div className="benchmark-result" key={result.id}>
                                        <h4>
                                            {result.aiModel?.provider} –{" "}
                                            {result.aiModel?.name}
                                        </h4>

                                        <p>Category: {result.category}</p>

                                        <p>
                                            Status: {result.success ? "Successful" : "Failed"}
                                        </p>

                                        <p>Response Time: {formatMilliseconds(result.responseTime)}</p>

                                        {result.error && (
                                            <p className="benchmark-error">
                                                Error: {result.error}
                                            </p>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    ))
                )}
            </section>
        </div>
    );
}

export default Benchmark;
