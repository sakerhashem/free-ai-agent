const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const createEmbeddedTaskWorker = require("../../src/services/embeddedTaskWorker");
const { isEmbeddedTaskWorkerEnabled } = require("../../src/services/embeddedTaskWorker");

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };

test("embedded worker is disabled unless explicitly enabled", () => {
    let createCount = 0;
    const manager = createEmbeddedTaskWorker({
        env: {},
        createWorker: () => { createCount += 1; },
        loggerInstance: silentLogger
    });

    assert.equal(isEmbeddedTaskWorkerEnabled({}), false);
    assert.equal(isEmbeddedTaskWorkerEnabled({ ENABLE_EMBEDDED_WORKER: "false" }), false);
    assert.equal(isEmbeddedTaskWorkerEnabled({ ENABLE_EMBEDDED_WORKER: "1" }), false);
    assert.equal(manager.enabled, false);
    assert.equal(manager.startAfterServerListen(), false);
    assert.equal(createCount, 0);
});

test("enabled embedded worker starts only after successful listen and leaves HTTP responsive", async () => {
    let createCount = 0;
    let startCount = 0;
    let receivedOptions;
    const manager = createEmbeddedTaskWorker({
        env: { ENABLE_EMBEDDED_WORKER: "true" },
        loggerInstance: silentLogger,
        createWorker: options => {
            createCount += 1;
            receivedOptions = options;
            return {
                start() { startCount += 1; },
                stop: async () => ({ stopped: true }),
                getState: () => ({ workerId: "embedded-test-worker" })
            };
        }
    });
    const app = express();
    app.get("/api/health", (_request, response) => response.json({ status: "healthy" }));
    let server;

    try {
        assert.equal(manager.enabled, true);
        assert.equal(createCount, 0, "constructing the backend must not start the worker");
        await new Promise((resolve, reject) => {
            server = app.listen(0, "127.0.0.1", () => {
                manager.startAfterServerListen();
                resolve();
            });
            server.once("error", reject);
        });

        assert.equal(createCount, 1);
        assert.equal(startCount, 1);
        assert.equal(receivedOptions.taskIdFilter, null);
        assert.equal(typeof receivedOptions.hasUsableModel, "function");

        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { status: "healthy" });
    } finally {
        await manager.stop();
        if (server?.listening) await new Promise(resolve => server.close(resolve));
    }
});

test("embedded worker starts once per backend process and shuts down gracefully once", async () => {
    let createCount = 0;
    let startCount = 0;
    let stopCount = 0;
    const manager = createEmbeddedTaskWorker({
        env: { ENABLE_EMBEDDED_WORKER: "true" },
        loggerInstance: silentLogger,
        createWorker: () => {
            createCount += 1;
            return {
                start() { startCount += 1; },
                stop: async () => {
                    stopCount += 1;
                    return { stopped: true, timedOut: false };
                },
                getState: () => ({ workerId: "embedded-singleton" })
            };
        }
    });

    assert.equal(manager.startAfterServerListen(), true);
    assert.equal(manager.startAfterServerListen(), false);
    assert.equal(createCount, 1);
    assert.equal(startCount, 1);

    const [firstStop, secondStop] = await Promise.all([manager.stop(), manager.stop()]);
    assert.deepEqual(firstStop, { stopped: true, timedOut: false, wasRunning: true });
    assert.deepEqual(secondStop, firstStop);
    assert.equal(stopCount, 1);
});

test("worker startup errors are logged without propagating into the Express process", async () => {
    const loggedErrors = [];
    const manager = createEmbeddedTaskWorker({
        env: { ENABLE_EMBEDDED_WORKER: "true" },
        createWorker: () => { throw new Error("temporary worker startup failure"); },
        loggerInstance: { ...silentLogger, error: (...args) => loggedErrors.push(args) }
    });

    assert.doesNotThrow(() => manager.startAfterServerListen());
    assert.equal(manager.getState().started, false);
    assert.equal(loggedErrors.length, 1);
    assert.deepEqual(await manager.stop(), { stopped: true, wasRunning: false });
});
