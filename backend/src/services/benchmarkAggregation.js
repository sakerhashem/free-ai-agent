
const prisma = require("../database/prismaClient");

function calculateSuccessTrend(history) {
    if (history.length < 4) {
        return "insufficient_data";
    }

    const chronologicalHistory = [...history].sort(
        (a, b) => new Date(a.completedAt) - new Date(b.completedAt)
    );

    const midpoint = Math.floor(chronologicalHistory.length / 2);

    const olderResults = chronologicalHistory.slice(0, midpoint);
    const recentResults = chronologicalHistory.slice(midpoint);

    const calculateRate = results =>
        results.filter(result => result.success).length / results.length * 100;

    const olderRate = calculateRate(olderResults);
    const recentRate = calculateRate(recentResults);

    const difference = recentRate - olderRate;

    if (difference >= 5) {
        return "improving";
    }

    if (difference <= -5) {
        return "declining";
    }

    return "stable";
}

async function getAggregatedBenchmarks(limit = 30) {
    const runs = await prisma.benchmarkRun.findMany({
        where: {
            completedAt: {
                not: null
            }
        },
        take: limit,
        orderBy: {
            completedAt: "desc"
        },
        include: {
            results: {
                include: {
                    aiModel: {
                        select: {
                            provider: true,
                            modelId: true,
                            name: true
                        }
                    }
                }
            }
        }
    });

    const aggregated = {};

    for (const run of runs) {
        const ageInDays = Math.max(
            0,
            (Date.now() - new Date(run.completedAt).getTime()) /
            (1000 * 60 * 60 * 24)
        );

        const recencyWeight = 1 / (1 + ageInDays / 7);

        for (const result of run.results) {
            const key = `${result.aiModel.provider}:${result.aiModel.modelId}:${result.category}`;

            if (!aggregated[key]) {
                aggregated[key] = {
                    provider: result.aiModel.provider,
                    model: result.aiModel.modelId,
                    name: result.aiModel.name,
                    category: result.category,
                    totalTests: 0,
                    successfulTests: 0,
                    totalResponseTime: 0,
                    runs: new Set(),
                    weightedTests: 0,
                    weightedSuccessfulTests: 0,
                    history: []
                };
            }

            const stats = aggregated[key];

            stats.totalTests++;
            stats.runs.add(run.id);
            stats.history.push({
                completedAt: run.completedAt,
                success: result.success,
                responseTime: result.responseTime
            });

            stats.weightedTests += recencyWeight;

            if (result.success) {
                stats.successfulTests++;
                stats.totalResponseTime += result.responseTime;

                stats.weightedSuccessfulTests += recencyWeight;
            }
        }
    }

    const now = Date.now();

    return Object.values(aggregated).map(stats => ({
        provider: stats.provider,
        model: stats.model,
        name: stats.name,
        category: stats.category,
        totalTests: stats.totalTests,
        successfulTests: stats.successfulTests,
        weightedTests: stats.weightedTests,
        weightedSuccessfulTests: stats.weightedSuccessfulTests,
        successRate: Math.round(
            (stats.successfulTests / stats.totalTests) * 100
        ),
        weightedSuccessRate: Math.round(
            (stats.weightedSuccessfulTests / stats.weightedTests) * 100
        ),
        successTrend: calculateSuccessTrend(stats.history),
        averageResponseTime: stats.successfulTests > 0
            ? Math.round(
                stats.totalResponseTime / stats.successfulTests
            )
            : null,
        benchmarkRuns: stats.runs.size,
        lastBenchmarkedAt: stats.history.length > 0
            ? new Date(
                Math.max(
                    ...stats.history.map(item =>
                        new Date(item.completedAt).getTime()
                    )
                )
            )
            : null,

        benchmarkAgeInDays: stats.history.length > 0
            ? Math.floor(
                (now - Math.max(
                    ...stats.history.map(item =>
                        new Date(item.completedAt).getTime()
                    )
                )) / (1000 * 60 * 60 * 24)
            )
            : null
    }));
}

module.exports = getAggregatedBenchmarks;
