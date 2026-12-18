const prisma = require("../database/prismaClient");

const WORKER_HEARTBEAT_FRESHNESS_MS = 45000;

function createWorkerHeartbeatService({
    prismaClient = prisma,
    workerId,
    now = () => new Date()
} = {}) {
    if (typeof workerId !== "string" || !workerId.trim()) {
        throw new TypeError("A worker id is required to record worker heartbeats.");
    }

    async function heartbeat(activeTaskCount = 0, status = "running") {
        if (!prismaClient.taskWorkerHeartbeat) return null;
        const timestamp = now();
        const count = Number.isInteger(activeTaskCount) && activeTaskCount >= 0
            ? activeTaskCount
            : 0;
        const allowedStatus = ["running", "stopping", "stopped"].includes(status)
            ? status
            : "running";

        return prismaClient.taskWorkerHeartbeat.upsert({
            where: { workerId },
            create: {
                workerId,
                status: allowedStatus,
                activeTaskCount: count,
                startedAt: timestamp,
                lastHeartbeatAt: timestamp,
                stoppedAt: allowedStatus === "stopped" ? timestamp : null
            },
            update: {
                status: allowedStatus,
                activeTaskCount: count,
                lastHeartbeatAt: timestamp,
                stoppedAt: allowedStatus === "stopped" ? timestamp : null
            }
        });
    }

    return {
        heartbeat,
        stop: activeTaskCount => heartbeat(activeTaskCount, "stopped")
    };
}

async function getTaskWorkerStatus({
    prismaClient = prisma,
    now = () => new Date(),
    freshnessMs = WORKER_HEARTBEAT_FRESHNESS_MS
} = {}) {
    const checkedAt = now();
    const cutoff = new Date(checkedAt.getTime() - freshnessMs);
    const workers = await prismaClient.taskWorkerHeartbeat.findMany({
        where: {
            status: "running",
            lastHeartbeatAt: { gte: cutoff }
        },
        select: {
            activeTaskCount: true,
            lastHeartbeatAt: true
        }
    });
    const latestHeartbeat = workers.reduce((latest, worker) => (
        !latest || worker.lastHeartbeatAt > latest ? worker.lastHeartbeatAt : latest
    ), null);

    return {
        status: workers.length > 0 ? "online" : "offline",
        online: workers.length > 0,
        workerCount: workers.length,
        activeTaskCount: workers.reduce((total, worker) => total + worker.activeTaskCount, 0),
        lastHeartbeatAt: latestHeartbeat ? latestHeartbeat.toISOString() : null,
        checkedAt: checkedAt.toISOString()
    };
}

module.exports = {
    createWorkerHeartbeatService,
    getTaskWorkerStatus,
    WORKER_HEARTBEAT_FRESHNESS_MS
};
