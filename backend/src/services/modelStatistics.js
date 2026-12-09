
function getModelStatistics(models) {
    const statistics = {
        total: models.length,
        free: 0,
        paid: 0,
        unknown: 0,
        providers: {}
    };

    models.forEach(model => {
        const provider = model.provider;
        const status = model.pricingStatus;

        // Algemene telling
        if (statistics[status] !== undefined) {
            statistics[status]++;
        }

        // Provider toevoegen als die nog niet bestaat
        if (!statistics.providers[provider]) {
            statistics.providers[provider] = {
                total: 0,
                free: 0,
                paid: 0,
                unknown: 0
            };
        }

        statistics.providers[provider].total++;

        if (statistics.providers[provider][status] !== undefined) {
            statistics.providers[provider][status]++;
        }
    });

    return statistics;
}

module.exports = getModelStatistics;
