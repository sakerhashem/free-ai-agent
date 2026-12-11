
import { useEffect, useState } from "react";

function Benchmark() {
    const [history, setHistory] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);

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
