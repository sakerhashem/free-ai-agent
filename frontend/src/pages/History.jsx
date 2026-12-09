
import { useEffect, useState } from "react";

function History() {
    const [history, setHistory] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    useEffect(() => {
        async function fetchHistory() {
            try {
                const response = await fetch(
                    "http://localhost:5000/api/models/history"
                );

                if (!response.ok) {
                    throw new Error("Failed to fetch model history");
                }

                const data = await response.json();
                setHistory(data.history);
            } catch (error) {
                setError(error.message);
            } finally {
                setLoading(false);
            }
        }

        fetchHistory();
    }, []);

    return (
        <div className="dashboard">
            <header className="dashboard-header">
                <div>
                    <h1>Model History</h1>
                    <p>Track historical AI model availability.</p>
                </div>
            </header>

            <section className="dashboard-content">
                <h2>Recent Model Checks</h2>

                {loading && <p>Loading history...</p>}

                {error && <p className="error-message">{error}</p>}

                {!loading && !error && (
                    <div className="model-table-container">
                        <table className="model-table">
                            <thead>
                                <tr>
                                    <th>Provider</th>
                                    <th>Model</th>
                                    <th>Availability</th>
                                    <th>Status</th>
                                    <th>Checked At</th>
                                </tr>
                            </thead>

                            <tbody>
                                {history.map((item) => (
                                    <tr key={item.id}>
                                        <td>{item.aiModel.provider}</td>
                                        <td>
                                            {item.aiModel.name || item.aiModel.modelId}
                                        </td>
                                        <td>
                                            <span className={`status-badge ${item.available ? "healthy" : "unavailable"}`}>
                                                {item.available ? "Available" : "Unavailable"}
                                            </span>
                                        </td>
                                        <td>
                                            <span className={`status-badge ${item.status}`}>
                                                {item.status}
                                            </span>
                                        </td>
                                        <td>
                                            {new Date(item.checkedAt).toLocaleString()}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>

                        {history.length === 0 && (
                            <p>No history records found.</p>
                        )}
                    </div>
                )}
            </section>
        </div>
    );
}

export default History;
