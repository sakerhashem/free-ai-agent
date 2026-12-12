
const getAggregatedBenchmarks = require("./benchmarkAggregation");

async function getBenchmarkRanking(taskType) {
    const benchmarks = await getAggregatedBenchmarks();

    const categoryBenchmarks = benchmarks.filter(result =>
        result.category === taskType &&
        result.totalTests >= 3 &&
        result.averageResponseTime !== null
    );

    if (categoryBenchmarks.length === 0) {
        return [];
    }

    const fastestResponseTime = Math.min(
        ...categoryBenchmarks.map(result => result.averageResponseTime)
    );

    const ranking = categoryBenchmarks.map(result => {
        const speedScore = Math.round(
            (fastestResponseTime / result.averageResponseTime) * 100
        );

        const benchmarkAge = result.benchmarkAgeInDays ?? 0;

        let freshnessFactor = 1;

        if (benchmarkAge > 30) {
            freshnessFactor = 0.90;
        } else if (benchmarkAge > 14) {
            freshnessFactor = 0.95;
        }

        let confidenceFactor = 0.70;

        if (result.totalTests > 20) {
            confidenceFactor = 1;
        } else if (result.totalTests > 10) {
            confidenceFactor = 0.95;
        } else if (result.totalTests > 5) {
            confidenceFactor = 0.85;
        }

        const reliabilityScore = result.weightedSuccessRate * freshnessFactor * confidenceFactor;

        const trendScores = {
            improving: 100,
            stable: 75,
            insufficient_data: 75,
            declining: 50
        };

        const trendScore = trendScores[result.successTrend] ?? 75;

        const overallScore = Math.round(
            reliabilityScore * 0.65 +
            speedScore * 0.30 +
            trendScore * 0.05
        );

        return {
            ...result,
            speedScore,
            overallScore,
            reliabilityScore: Math.round(reliabilityScore),
            trendScore
        };
    });

    return ranking.sort(
        (a, b) => b.overallScore - a.overallScore
    );
}

module.exports = getBenchmarkRanking;
