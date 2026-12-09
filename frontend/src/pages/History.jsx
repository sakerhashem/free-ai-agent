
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
                    <p>History records found: {history.length}</p>
                )}
            </section>
        </div>
    );
}

export default History;
