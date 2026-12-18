const test = require("node:test");
const assert = require("node:assert/strict");
const {
    createWorkerHeartbeatService,
    getTaskWorkerStatus,
    WORKER_HEARTBEAT_FRESHNESS_MS
} = require("../../src/services/workerHeartbeatService");

function makePrisma(initial = []) {
    const records = new Map(initial.map(record => [record.workerId, { ...record }]));
    return {
        records,
        taskWorkerHeartbeat: {
            upsert: async ({ where, create, update }) => {
                const current = records.get(where.workerId);
                const next = { ...(current || create), ...(current ? update : {}) };
                records.set(where.workerId, next);
                return next;
            },
            findMany: async ({ where }) => [...records.values()].filter(record =>
                record.status === where.status &&
                record.lastHeartbeatAt >= where.lastHeartbeatAt.gte
            )
        }
    };
}

test("records worker startup, active task count, and clean shutdown", async () => {
    let current = new Date("2026-12-18T12:00:00.000Z");
    const db = makePrisma();
    const service = createWorkerHeartbeatService({
        prismaClient: db,
        workerId: "worker-test",
        now: () => current
    });

    await service.heartbeat(2);
    assert.equal(db.records.get("worker-test").status, "running");
    assert.equal(db.records.get("worker-test").activeTaskCount, 2);

    current = new Date("2026-12-18T12:00:15.000Z");
    await service.stop(0);
    assert.equal(db.records.get("worker-test").status, "stopped");
    assert.equal(db.records.get("worker-test").activeTaskCount, 0);
    assert.equal(db.records.get("worker-test").stoppedAt.toISOString(), current.toISOString());
});

test("worker status aggregates only fresh running workers without exposing worker ids", async () => {
    const now = new Date("2026-12-18T12:01:00.000Z");
    const db = makePrisma([
        { workerId: "fresh-a", status: "running", activeTaskCount: 2, lastHeartbeatAt: new Date(now.getTime() - 1000) },
        { workerId: "fresh-b", status: "running", activeTaskCount: 1, lastHeartbeatAt: new Date(now.getTime() - 2000) },
        { workerId: "stale", status: "running", activeTaskCount: 9, lastHeartbeatAt: new Date(now.getTime() - WORKER_HEARTBEAT_FRESHNESS_MS - 1) },
        { workerId: "stopped", status: "stopped", activeTaskCount: 0, lastHeartbeatAt: now }
    ]);
    const status = await getTaskWorkerStatus({ prismaClient: db, now: () => now });

    assert.equal(status.status, "online");
    assert.equal(status.workerCount, 2);
    assert.equal(status.activeTaskCount, 3);
    assert.equal(status.lastHeartbeatAt, new Date(now.getTime() - 1000).toISOString());
    assert.equal(Object.hasOwn(status, "workerIds"), false);
});

test("reports offline when no recent running worker heartbeat exists", async () => {
    const now = new Date("2026-12-18T12:01:00.000Z");
    const db = makePrisma([
        { workerId: "stale", status: "running", activeTaskCount: 1, lastHeartbeatAt: new Date(now.getTime() - 60000) }
    ]);
    const status = await getTaskWorkerStatus({ prismaClient: db, now: () => now });
    assert.equal(status.online, false);
    assert.equal(status.workerCount, 0);
    assert.equal(status.activeTaskCount, 0);
    assert.equal(status.lastHeartbeatAt, null);
});
