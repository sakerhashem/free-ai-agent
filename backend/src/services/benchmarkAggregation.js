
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
                    runs: new Set()
                };
            }

            const stats = aggregated[key];

            stats.totalTests++;
            stats.runs.add(run.id);

            if (result.success) {
                stats.successfulTests++;
                stats.totalResponseTime += result.responseTime;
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
        averageResponseTime: stats.successfulTests > 0
            ? Math.round(
                stats.totalResponseTime / stats.successfulTests
            )
            : null,
        benchmarkRuns: stats.runs.size
    }));
}

module.exports = getAggregatedBenchmarks;
