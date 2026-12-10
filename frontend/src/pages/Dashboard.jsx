
import { useEffect, useState } from "react";
import StatsCards from "../components/StatsCards";
import { getModelStats, getModels, refreshModels } from "../services/modelService";
import ModelTable from "../components/ModelTable";

function Dashboard() {
    const [stats, setStats] = useState(null);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [models, setModels] = useState([]);
    const [searchTerm, setSearchTerm] = useState("");
    const [selectedProvider, setSelectedProvider] = useState("all");
    const [error, setError] = useState("");

    useEffect(() => {
        async function fetchStats() {
            try {
                const data = await getModelStats();
                setStats(data);
            } catch (error) {
                setError(error.message);
            } finally {
                setLoading(false);
            }
        }

        fetchStats();
        fetchModels();
    }, []);

    
    async function handleRefresh() {
        try {
            setRefreshing(true);
            setError("");

            await refreshModels();

            const [updatedStats, updatedModels] = await Promise.all([
                getModelStats(),
                getModels()
            ]);

            setStats(updatedStats);
            setModels(updatedModels);

        } catch (error) {
            setError(error.message);
        } finally {
            setRefreshing(false);
        }
    }


    async function fetchModels() {
        try {
            const data = await getModels();
            setModels(data);
        } catch (error) {
            setError(error.message);
        }
    }

    const filteredModels = models.filter((model) => {
        const search = searchTerm.toLowerCase();

        const matchesSearch =
            model.provider.toLowerCase().includes(search) ||
            model.name?.toLowerCase().includes(search) ||
            model.id.toLowerCase().includes(search);

        const matchesProvider =
            selectedProvider === "all" ||
            model.provider === selectedProvider;

        return matchesSearch && matchesProvider;
    });

    const providers = [...new Set(models.map((model) => model.provider))];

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
            </header>

            <section className="dashboard-content">
                <h2>Overview</h2>

                {loading && <p>Loading statistics...</p>}

                {error && <p className="error-message">{error}</p>}

                {!loading && !error && (
                    <>
                        <StatsCards stats={stats} />
                        <div className="models-section">
                            <h2>Free AI Models</h2>

                            <div className="model-filters">
                                <input
                                    type="text"
                                    className="model-search"
                                    placeholder="Search models or providers..."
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
                                Showing {filteredModels.length} of {models.length} models
                            </p>
                            <ModelTable models={filteredModels} />
                        </div>
                    </>    
                )}
            </section>
        </div>
    );
}

export default Dashboard;
