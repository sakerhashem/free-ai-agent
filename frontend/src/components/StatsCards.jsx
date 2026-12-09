
function StatsCards({ stats }) {
    const cards = [
        {
            title: "Total Models",
            value: stats?.totalModels ?? 0,
            icon: "🤖"
        },
        {
            title: "Available Models",
            value: stats?.availableModels ?? 0,
            icon: "✅"
        },
        {
            title: "Unavailable Models",
            value: stats?.unavailableModels ?? 0,
            icon: "⚠️"
        },
        {
            title: "Providers",
            value: stats?.providerCount ?? 0,
            icon: "🔌"
        }
    ];

    return (
        <div className="stats-grid">
            {cards.map((card) => (
                <div className="stat-card" key={card.title}>
                    <div className="stat-card-header">
                        <span>{card.title}</span>
                        <span>{card.icon}</span>
                    </div>

                    <h2>{card.value}</h2>
                </div>
            ))}
        </div>
    );
}

export default StatsCards;
