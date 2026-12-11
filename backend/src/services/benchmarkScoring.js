function calculateBenchmarkScores(results) {
    const categories = ["coding", "reasoning", "general"];

    const modelScores = {};

    for (const result of results) {
        if (!modelScores[result.model]) {
            modelScores[result.model] = {
                model: result.model,
                totalTests: 0,
                successfulTests: 0,
                totalResponseTime: 0,
                categories: {}
            };
        }

        const stats = modelScores[result.model];

        stats.totalTests++;

        if (result.success) {
            stats.successfulTests++;
            stats.totalResponseTime += result.responseTime;
        }

        if (!stats.categories[result.category]) {
            stats.categories[result.category] = {
                total: 0,
                successful: 0,
                averageResponseTime: 0,
                totalResponseTime: 0
            };
        }

        const categoryStats = stats.categories[result.category];

        categoryStats.total++;

        if (result.success) {
            categoryStats.successful++;
            categoryStats.totalResponseTime += result.responseTime;
        }
    }

    for (const stats of Object.values(modelScores)) {
        stats.successRate = Math.round(
            (stats.successfulTests / stats.totalTests) * 100
        );

        stats.averageResponseTime = stats.successfulTests > 0
            ? Math.round(stats.totalResponseTime / stats.successfulTests)
            : null;

        for (const category of categories) {
            const categoryStats = stats.categories[category];

            if (!categoryStats) continue;

            categoryStats.successRate = Math.round(
                (categoryStats.successful / categoryStats.total) * 100
            );

            categoryStats.averageResponseTime = categoryStats.successful > 0
                ? Math.round(
                    categoryStats.totalResponseTime / categoryStats.successful
                )
                : null;

            delete categoryStats.totalResponseTime;
        }

        delete stats.totalResponseTime;
    }

    return Object.values(modelScores);
}

module.exports = calculateBenchmarkScores;