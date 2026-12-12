
import { useEffect, useState } from "react";

function Benchmark() {
    const [history, setHistory] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [trends, setTrends] = useState([]);

    useEffect(() => {
        async function fetchBenchmarkHistory() {
            try {
                const response = await fetch(
                    "http://localhost:5000/api/benchmarks/history"
                );

                if (!response.ok) {
                    throw new Error("Failed to fetch benchmark history");
                }

                const data = await response.json();

                setHistory(data.history || []);

                const trendsResponse = await fetch(
                    "http://localhost:5000/api/benchmarks/trends"
                );

                if (!trendsResponse.ok) {
                    throw new Error("Failed to fetch benchmark trends");
                }

                const trendsData = await trendsResponse.json();

                setTrends(trendsData.trends || []);

            } catch (error) {
                setError(error.message);
            } finally {
                setLoading(false);
            }
        }

        fetchBenchmarkHistory();
    }, []);

    if (loading) {
        return <p>Loading benchmark history...</p>;
    }

    if (error) {
        return <p>Error: {error}</p>;
    }

    return (
        <div className="benchmark-page">
            <h1>Benchmark Results</h1>

            <div className="benchmark-stats">
                <div className="benchmark-stat-card">
                    <h3>Total Runs</h3>
                    <p>{history.length}</p>
                </div>

                <div className="benchmark-stat-card">
                    <h3>Total Tests</h3>
                    <p>
                        {history.reduce((total, run) => total + run.totalTests, 0)}
                    </p>
                </div>

                <div className="benchmark-stat-card">
                    <h3>Successful Tests</h3>
                    <p>
                        {history.reduce((total, run) => total + run.successfulTests, 0)}
                    </p>
                </div>

                <div className="benchmark-stat-card">
                    <h3>Failed Tests</h3>
                    <p>
                        {history.reduce((total, run) => total + run.failedTests, 0)}
                    </p>
                </div>
            </div>

            <div className="benchmark-trends">
                <h2>Model Performance Trends</h2>

                {trends.length === 0 ? (
                    <p>No benchmark trends available.</p>
                ) : (
                    <div className="benchmark-results">
                        {trends.map((trend) => (
                            <div
                                className="benchmark-result"
                                key={`${trend.provider}-${trend.model}-${trend.category}`}
                            >
                                <h4>
                                    {trend.provider} – {trend.name}
                                </h4>

                                <p>Category: {trend.category}</p>

                                <p>
                                    Success rate: {trend.successRate}%
                                </p>

                                <p>
                                    Weighted success rate: {trend.weightedSuccessRate}%
                                </p>

                                <p>
                                    Average response time: {trend.averageResponseTime} ms
                                </p>

                                <p>
                                    Benchmark runs: {trend.benchmarkRuns}
                                </p>

                                <p>
                                    Total tests: {trend.totalTests}
                                </p>

                                <div className="benchmark-score-breakdown">
                                    <p>Reliability Score: {trend.reliabilityScore ?? "N/A"}</p>
                                    <p>Speed Score: {trend.speedScore ?? "N/A"}</p>
                                    <p>Trend Score: {trend.trendScore ?? "N/A"}</p>
                                    <p>Overall Score: {trend.overallScore ?? "N/A"}</p>
                                </div>

                                <p>
                                    Trend:{" "}
                                    <span
                                        className={`benchmark-trend ${
                                            trend.successTrend.replace("_", "-")
                                        }`}
                                    >
                                        {trend.successTrend === "improving" && "↑ "}
                                        {trend.successTrend === "declining" && "↓ "}
                                        {trend.successTrend === "stable" && "→ "}
                                        {trend.successTrend.replace("_", " ")}
                                    </span>
                                </p>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            <div className="benchmark-history">
                <h2>Benchmark History</h2>

                {history.map((run) => (
                    <div className="benchmark-run" key={run.id}>
                        <h3>
                            Benchmark Run – {new Date(run.startedAt).toLocaleString()}
                        </h3>

                        <p>
                            Tests: {run.successfulTests}/{run.totalTests} successful
                        </p>

                        <div className="benchmark-results">
                            {run.results.map((result) => (
                                <div className="benchmark-result" key={result.id}>
                                    <h4>
                                        {result.aiModel.provider} – {result.aiModel.name}
                                    </h4>

                                    <p>Category: {result.category}</p>

                                    <p>
                                        Status: {result.success ? "Successful" : "Failed"}
                                    </p>

                                    <p>Response time: {result.responseTime} ms</p>

                                    {result.error && (
                                        <p className="benchmark-error">
                                            Error: {result.error}
                                        </p>
                                    )}
                                </div>
                            ))}
                        </div>
                    </div>
                ))}
            </div>

        </div>
    );
}

export default Benchmark;
