
import { useEffect, useState } from "react";

function History() {
    const [history, setHistory] = useState([]);
    const [loading, setLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState("");
    const [selectedProvider, setSelectedProvider] = useState("all");
    const [error, setError] = useState("");

    useEffect(() => {
        async function fetchHistory() {
            try {
                const response = await fetch(
                    `${import.meta.env.VITE_API_URL || "http://localhost:5000"}/api/models/history`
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

    const providers = [
        ...new Set(history.map((item) => item.aiModel.provider))
    ];

    const filteredHistory = history.filter((item) => {
        const search = searchTerm.toLowerCase();

        const matchesSearch =
            item.aiModel.provider.toLowerCase().includes(search) ||
            (item.aiModel.name || item.aiModel.modelId).toLowerCase().includes(search) ||
            item.status.toLowerCase().includes(search);

        const matchesProvider =
            selectedProvider === "all" ||
            item.aiModel.provider === selectedProvider;

        return matchesSearch && matchesProvider;
    });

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

                <div className="history-filters">
                    <input
                        type="text"
                        className="model-search"
                        placeholder="Search history..."
                        value={searchTerm}
                        onChange={(event) => setSearchTerm(event.target.value)}
                    />

                    <select
                        className="provider-filter"
                        value={selectedProvider}
                        onChange={(event) => setSelectedProvider(event.target.value)}
                    >
                        <option value="all">All Providers</option>

                        {providers.map((provider) => (
                            <option key={provider} value={provider}>
                                {provider}
                            </option>
                        ))}
                    </select>
                </div>

                <p className="model-count">
                    Showing {filteredHistory.length} of {history.length} records
                </p>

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
                                {filteredHistory.map((item) => (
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

                        {filteredHistory.length === 0 && (
                            <p>No history records found.</p>
                        )}
                    </div>
                )}
            </section>
        </div>
    );
}

export default History;
