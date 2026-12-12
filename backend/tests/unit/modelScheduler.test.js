
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    createModelScheduler
} = require("../../src/services/modelScheduler");

function createDeferred() {
    let resolve;
    let reject;

    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });

    return { promise, resolve, reject };
}

function createHarness({
    refreshModelsFn = async () => [],
    runBenchmarksFn = async () => ({ results: [] })
} = {}) {
    const scheduledJobs = [];
    const stoppedTasks = [];
    const logs = [];

    const cronClient = {
        schedule(expression, callback) {
            const task = {
                expression,
                callback,
                stop() {
                    stoppedTasks.push(expression);
                }
            };

            scheduledJobs.push(task);

            return task;
        }
    };

    const loggerInstance = {
        info(message, metadata) {
            logs.push({ level: "info", message, metadata });
        },
        warn(message, metadata) {
            logs.push({ level: "warn", message, metadata });
        },
        error(message, metadata) {
            logs.push({ level: "error", message, metadata });
        }
    };

    const scheduler = createModelScheduler({
        cronClient,
        refreshModelsFn,
        runBenchmarksFn,
        loggerInstance
    });

    return {
        scheduler,
        scheduledJobs,
        stoppedTasks,
        logs
    };
}

async function flushPromises() {
    await new Promise(resolve => setImmediate(resolve));
}

describe("Model scheduler", () => {
    it("starts the initial refresh and registers both cron jobs", async () => {
        const refreshStarted = createDeferred();

        const harness = createHarness({
            refreshModelsFn: async () => {
                refreshStarted.resolve();
                return [];
            }
        });

        harness.scheduler.start();

        await refreshStarted.promise;
        await flushPromises();

        assert.equal(harness.scheduledJobs.length, 2);
        assert.equal(harness.scheduledJobs[0].expression, "*/30 * * * *");
        assert.equal(harness.scheduledJobs[1].expression, "0 3 * * *");

        assert.ok(
            harness.logs.some(log =>
                log.message === "Scheduled job completed"
            )
        );
    });

    it("does not start the scheduler twice", () => {
        const harness = createHarness();

        harness.scheduler.start();
        harness.scheduler.start();

        assert.equal(harness.scheduledJobs.length, 2);
        assert.ok(
            harness.logs.some(log =>
                log.message === "Model scheduler already started"
            )
        );
    });

    it("skips a refresh when another refresh is already running", async () => {
        const refreshStarted = createDeferred();
        const refreshCompletion = createDeferred();

        let refreshCalls = 0;

        const harness = createHarness({
            refreshModelsFn: async () => {
                refreshCalls++;
                refreshStarted.resolve();

                return refreshCompletion.promise;
            }
        });

        harness.scheduler.start();

        await refreshStarted.promise;

        harness.scheduledJobs[0].callback();

        assert.equal(refreshCalls, 1);

        assert.ok(
            harness.logs.some(log =>
                log.message === "Scheduled job already running; skipping"
            )
        );

        refreshCompletion.resolve([]);

        await harness.scheduler.stop();
    });

    it("registers a benchmark returning null as skipped", async () => {
        const harness = createHarness({
            runBenchmarksFn: async () => null
        });

        harness.scheduler.start();

        harness.scheduledJobs[1].callback();

        await flushPromises();

        assert.ok(
            harness.logs.some(log =>
                log.message === "Scheduled job skipped by service"
            )
        );

        assert.equal(
            harness.logs.some(log =>
                log.message === "Scheduled job completed" &&
                log.metadata.job === "dailyBenchmark"
            ),
            false
        );

        await harness.scheduler.stop();
    });

    it("logs a failed job without crashing the scheduler", async () => {
        const harness = createHarness({
            refreshModelsFn: async () => {
                throw new Error("Refresh failed");
            }
        });

        harness.scheduler.start();

        await flushPromises();

        assert.ok(
            harness.logs.some(log =>
                log.message === "Scheduled job failed"
            )
        );

        assert.equal(harness.scheduledJobs.length, 2);

        await harness.scheduler.stop();
    });

    it("stops cron jobs and waits for active jobs", async () => {
        const refreshStarted = createDeferred();
        const refreshCompletion = createDeferred();

        const harness = createHarness({
            refreshModelsFn: async () => {
                refreshStarted.resolve();
                return refreshCompletion.promise;
            }
        });

        harness.scheduler.start();

        await refreshStarted.promise;

        let stopCompleted = false;

        const stopping = harness.scheduler.stop().then(() => {
            stopCompleted = true;
        });

        assert.equal(harness.stoppedTasks.length, 2);
        assert.equal(stopCompleted, false);

        refreshCompletion.resolve([]);

        await stopping;

        assert.equal(stopCompleted, true);
        assert.ok(
            harness.logs.some(log =>
                log.message === "Model scheduler stopped"
            )
        );
    });

    it("does not start jobs after shutdown", async () => {
        let refreshCalls = 0;

        const harness = createHarness({
            refreshModelsFn: async () => {
                refreshCalls++;
                return [];
            }
        });

        harness.scheduler.start();

        await flushPromises();

        await harness.scheduler.stop();

        const callsBefore = refreshCalls;

        harness.scheduledJobs[0].callback();

        await flushPromises();

        assert.equal(refreshCalls, callsBefore);
    });
});
