
const prisma = require("../database/prismaClient");

async function getModelHistory(limit = 50) {
    return await prisma.modelCheck.findMany({
        take: limit,
        orderBy: {
            checkedAt: "desc"
        },
        include: {
            aiModel: {
                select: {
                    provider: true,
                    modelId: true,
                    name: true
                }
            }
        }
    });
}

module.exports = getModelHistory;
