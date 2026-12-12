
const getAggregatedBenchmarks = require("./benchmarkAggregation");

async function getBenchmarkRanking(taskType, benchmarkLoader = getAggregatedBenchmarks) {
    const benchmarks = await benchmarkLoader();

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

        const weightedTests = result.weightedTests;
        const weightedSuccessfulTests = result.weightedSuccessfulTests;

        // Neutrale uitgangswaarde voor onvoldoende testgegevens
        const priorStrength = 4;
        const priorSuccessRate = 50;

        // Betrouwbaarheid corrigeren op basis van het aantal gewogen tests
        const reliabilityScore =
            (
                weightedSuccessfulTests +
                priorStrength * (priorSuccessRate / 100)
            ) /
            (weightedTests + priorStrength) * 100;

        // Indicatie van de hoeveelheid beschikbare testgegevens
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
