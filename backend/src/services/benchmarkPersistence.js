
const prisma = require("../database/prismaClient");

function createBenchmarkPersistence(prismaClient = prisma) {
    async function startBenchmarkRun() {
        return prismaClient.benchmarkRun.create({
            data: {
                status: "running"
            }
        });
    }

    async function saveBenchmarkResults(runId, results) {
        return prismaClient.$transaction(async transaction => {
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
                        benchmarkRunId: runId,
                        aiModelId: aiModel.id,
                        category: result.category,
                        success: result.success,
                        responseTime: result.responseTime,
                        error: result.error || null
                    }
                });
            }
        });
    }

    async function completeBenchmarkRun(runId, results) {
        const benchmarkRun = await prismaClient.benchmarkRun.findUnique({
            where: { id: runId },
            select: { startedAt: true }
        });

        if (!benchmarkRun) {
            throw new Error(`Benchmark run not found: ${runId}`);
        }

        const completedAt = new Date();

        return prismaClient.benchmarkRun.update({
            where: { id: runId },
            data: {
                status: "completed",
                completedAt,
                durationMs: completedAt.getTime() - benchmarkRun.startedAt.getTime(),
                totalTests: results.length,
                successfulTests: results.filter(result => result.success).length,
                failedTests: results.filter(result => !result.success).length
            }
        });
    }

    async function failBenchmarkRun(runId, error) {
        const benchmarkRun = await prismaClient.benchmarkRun.findUnique({
            where: { id: runId },
            select: { startedAt: true }
        });

        if (!benchmarkRun) {
            throw new Error(`Benchmark run not found: ${runId}`);
        }

        const completedAt = new Date();

        return prismaClient.benchmarkRun.update({
            where: { id: runId },
            data: {
                status: "failed",
                completedAt,
                durationMs: completedAt.getTime() - benchmarkRun.startedAt.getTime(),
                error: error instanceof Error ? error.message : String(error)
            }
        });
    }

    return {
        startBenchmarkRun,
        saveBenchmarkResults,
        completeBenchmarkRun,
        failBenchmarkRun
    };
}

module.exports = {
    ...createBenchmarkPersistence(),
    createBenchmarkPersistence
};
