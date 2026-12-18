require("dotenv").config();
const { isStandaloneTaskWorkerEnabled } = require("./services/workerActivation");

if (!isStandaloneTaskWorkerEnabled()) {
    process.stdout.write("Standalone task worker is disabled. Set ENABLE_STANDALONE_TASK_WORKER=true to start it intentionally.\n");
    process.exit(0);
}

const { readTaskIdFilterFromArgs } = require("./services/taskWorker");
const hasUsableModel = require("./services/taskModelAvailability");

let taskIdFilter;
try {
    taskIdFilter = readTaskIdFilterFromArgs(process.argv.slice(2));
} catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
}

const prisma = require("./database/prismaClient");
const createTaskWorker = require("./services/taskWorker");
const { logger } = require("./services/logger");

const worker = createTaskWorker({ prismaClient: prisma, taskIdFilter, hasUsableModel });
let shutdownPromise;

async function shutdown(signal) {
    if (shutdownPromise) return shutdownPromise;

    shutdownPromise = (async () => {
        logger.info("Task worker shutdown requested", {
            signal,
            workerId: worker.getState().workerId
        });

        const result = await worker.stop();
        if (result.timedOut) {
            logger.error("Task worker exceeded shutdown grace period; leases will expire for recovery", {
                workerId: worker.getState().workerId,
                activeTaskIds: result.activeTaskIds
            });
            setTimeout(() => {
                prisma.$disconnect()
                    .catch(() => {})
                    .finally(() => process.exit(1));
            }, 1000);
            return;
        }

        await prisma.$disconnect();
        logger.info("Task worker shutdown completed", {
            workerId: worker.getState().workerId
        });
    })();

    return shutdownPromise;
}

process.once("SIGINT", () => {
    shutdown("SIGINT").catch(error => {
        logger.error("Task worker shutdown failed", { error });
        process.exitCode = 1;
    });
});

process.once("SIGTERM", () => {
    shutdown("SIGTERM").catch(error => {
        logger.error("Task worker shutdown failed", { error });
        process.exitCode = 1;
    });
});

worker.start();
