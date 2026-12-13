
const getAggregatedBenchmarks = require("./benchmarkAggregation");

async function getBenchmarkRanking(
    taskType,
    benchmarkSource = getAggregatedBenchmarks
) {
    // Ondersteunt zowel een bestaande loaderfunctie als vooraf opgehaalde data.
    const benchmarks = Array.isArray(benchmarkSource)
        ? benchmarkSource
        : await benchmarkSource();

    const categoryBenchmarks = benchmarks.filter(result =>
        result.category === taskType &&
        result.totalTests >= 1 &&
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

        const weightedTests = result.weightedTests;
        const weightedSuccessfulTests = result.weightedSuccessfulTests;

        const priorStrength = 4;
        const priorSuccessRate = 50;

        const reliabilityScore =
            (
                weightedSuccessfulTests +
                priorStrength * (priorSuccessRate / 100)
            ) /
            (weightedTests + priorStrength) * 100;

        const confidenceScore =
            (weightedTests / (weightedTests + priorStrength)) * 100;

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
            confidenceScore: Math.round(confidenceScore),
            trendScore
        };
    });

    return ranking.sort(
        (a, b) => b.overallScore - a.overallScore
    );
}

module.exports = getBenchmarkRanking;
