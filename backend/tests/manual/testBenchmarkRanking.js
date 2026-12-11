
const getBenchmarkRanking = require("../../src/services/benchmarkRanking");
const prisma = require("../../src/database/prismaClient");

async function main() {
    const categories = ["coding", "reasoning", "general"];

    for (const category of categories) {
        console.log(`\nRanking: ${category}`);

        const ranking = await getBenchmarkRanking(category);

        console.table(
            ranking.map((model, index) => ({
                rank: index + 1,
                provider: model.provider,
                model: model.name,
                totalTests: model.totalTests,
                benchmarkRuns: model.benchmarkRuns,
                successRate: `${model.successRate}%`,
                reliabilityScore: model.reliabilityScore,
                responseTime: `${model.averageResponseTime} ms`,
                speedScore: model.speedScore,
                overallScore: model.overallScore
            }))
        );
    }
}

main()
    .catch(console.error)
    .finally(async () => {
        await prisma.$disconnect();
    });
