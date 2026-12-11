
const prisma = require("../database/prismaClient");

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
                    weightedSuccessfulTests: 0
                };
            }

            const stats = aggregated[key];

            stats.totalTests++;
            stats.runs.add(run.id);

            stats.weightedTests += recencyWeight;

            if (result.success) {
                stats.successfulTests++;
                stats.totalResponseTime += result.responseTime;

                stats.weightedSuccessfulTests += recencyWeight;
            }
        }
    }

    return Object.values(aggregated).map(stats => ({
        provider: stats.provider,
        model: stats.model,
        name: stats.name,
        category: stats.category,
        totalTests: stats.totalTests,
        successfulTests: stats.successfulTests,
        successRate: Math.round(
            (stats.successfulTests / stats.totalTests) * 100
        ),
        weightedSuccessRate: Math.round(
            (stats.weightedSuccessfulTests / stats.weightedTests) * 100
        ),
        averageResponseTime: stats.successfulTests > 0
            ? Math.round(
                stats.totalResponseTime / stats.successfulTests
            )
            : null,
        benchmarkRuns: stats.runs.size
    }));
}

module.exports = getAggregatedBenchmarks;
