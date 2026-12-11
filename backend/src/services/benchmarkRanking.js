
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

        const reliabilityScore = result.weightedSuccessRate;

        const overallScore = Math.round(
            reliabilityScore * 0.7 +
            speedScore * 0.3
        );

        return {
            ...result,
            speedScore,
            overallScore,
            reliabilityScore: Math.round(reliabilityScore)
        };
    });

    return ranking.sort(
        (a, b) => b.overallScore - a.overallScore
    );
}

module.exports = getBenchmarkRanking;
