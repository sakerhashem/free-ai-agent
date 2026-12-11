
const prisma = require("../database/prismaClient");

async function saveBenchmarkResults(results) {
    return prisma.$transaction(async (transaction) => {
        const benchmarkRun = await transaction.benchmarkRun.create({
            data: {
                totalTests: results.length,
                successfulTests: results.filter(result => result.success).length,
                failedTests: results.filter(result => !result.success).length
            }
        });

        for (const result of results) {
            const aiModel = await transaction.aIModel.findUnique({
                where: {
                    provider_modelId: {
                        provider: result.provider,
                        modelId: result.model
                    }
                }
            });

            if (!aiModel) {
                throw new Error(
                    `Model not found in database: ${result.provider} - ${result.model}`
                );
            }

            await transaction.benchmarkResult.create({
                data: {
                    benchmarkRunId: benchmarkRun.id,
                    aiModelId: aiModel.id,
                    category: result.category,
                    success: result.success,
                    responseTime: result.responseTime,
                    error: result.error || null
                }
            });
        }

        return benchmarkRun;
    });
}

async function completeBenchmarkRun(runId) {
    return prisma.benchmarkRun.update({
        where: {
            id: runId
        },
        data: {
            completedAt: new Date()
        }
    });
}

module.exports = {
    saveBenchmarkResults,
    completeBenchmarkRun
};
