
const prisma = require("../database/prismaClient");

async function getBenchmarkHistory(limit = 20) {
    const history = await prisma.benchmarkRun.findMany({
        take: limit,
        orderBy: {
            startedAt: "desc"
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

    return history;
}

module.exports = getBenchmarkHistory;
