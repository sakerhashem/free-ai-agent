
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

    const models = Object.values(modelScores);

    // Bereken gemiddelde responstijd per model.
    for (const stats of models) {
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

    // Snelheidsscore: snelste model krijgt 100 punten.
    const responseTimes = models
        .filter(model => model.averageResponseTime !== null)
        .map(model => model.averageResponseTime);

    const fastestResponseTime = Math.min(...responseTimes);

    for (const stats of models) {
        stats.speedScore = stats.averageResponseTime !== null
            ? Math.round(
                (fastestResponseTime / stats.averageResponseTime) * 100
            )
            : 0;

        // Gecombineerde score: 70% betrouwbaarheid, 30% snelheid.
        stats.overallScore = Math.round(
            stats.successRate * 0.7 +
            stats.speedScore * 0.3
        );
    }

    return models.sort(
        (a, b) => b.overallScore - a.overallScore
    );
}

module.exports = calculateBenchmarkScores;
