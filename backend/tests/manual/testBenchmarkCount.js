
const prisma = require("../../src/database/prismaClient")

async function main() {
    const count = await prisma.benchmarkRun.count({
        where: {
            completedAt: {
                not: null
            }
        }
    });

    console.log("Completed benchmark runs:", count);
}

main()
    .catch(console.error)
    .finally(async () => {
        await prisma.$disconnect();
    });
