
function ModelTable({ models }) {
    function getStatus(model) {
        if (model.available === true) return "healthy";
        if (model.available === false) return "unavailable";
        return "not_checked";
    }

    function getStatusLabel(status) {
        const labels = {
            healthy: "Healthy",
            unavailable: "Unavailable",
            not_checked: "Not checked",
            error: "Error"
        };

        return labels[status] || status;
    }

    return (
        <div className="model-table-container">
            <table className="model-table">
                <thead>
                    <tr>
                        <th>Provider</th>
                        <th>Model</th>
                        <th>Status</th>
                    </tr>
                </thead>
                <tbody>
                    {models.map((model) => {
                        const status = getStatus(model);

                        return (
                            <tr key={`${model.provider}-${model.id}`}>
                                <td>{model.provider}</td>
                                <td>{model.name || model.id}</td>
                                <td>
                                    <span className={`status-badge ${status}`}>
                                        {getStatusLabel(status)}
                                    </span>
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>

            {models.length === 0 && <p>No models found.</p>}
        </div>
    );
}

export default ModelTable;
