
const cron = require("node-cron");
const { refreshAvailableModels } = require("./modelCache");
const runBenchmarks = require("./benchmarkRunner");
const { logger } = require("./logger");

function createModelScheduler({
    cronClient = cron,
    refreshModelsFn = refreshAvailableModels,
    runBenchmarksFn = runBenchmarks,
    loggerInstance = logger
} = {}) {
    const tasks = [];
    const runningJobs = new Map();

    let isStopped = false;

    async function runJob(name, job) {
        if (isStopped) {
            return { status: "stopped" };
        }

        if (runningJobs.has(name)) {
            loggerInstance.warn("Scheduled job already running; skipping", {
                job: name
            });

            return { status: "skipped" };
        }

        const jobPromise = Promise.resolve().then(async () => {
            loggerInstance.info("Scheduled job started", {
                job: name
            });

            try {
                const result = await job();

                if (result === null) {
                    loggerInstance.warn("Scheduled job skipped by service", {
                        job: name
                    });

                    return { status: "skipped" };
                }

                loggerInstance.info("Scheduled job completed", {
                    job: name
                });

                return {
                    status: "completed",
                    result
                };
            } catch (error) {
                loggerInstance.error("Scheduled job failed", {
                    job: name,
                    error
                });

                return {
                    status: "failed"
                };
            } finally {
                runningJobs.delete(name);
            }
        });

        runningJobs.set(name, jobPromise);

        return jobPromise;
    }

    function start() {
        if (tasks.length > 0) {
            loggerInstance.warn("Model scheduler already started");
            return controller;
        }

        isStopped = false;

        // Initial model refresh
        runJob("modelRefresh", refreshModelsFn);

        // Refresh models every 30 minutes
        tasks.push(
            cronClient.schedule("*/30 * * * *", () => {
                runJob("modelRefresh", refreshModelsFn);
            })
        );

        // Run benchmarks daily at 03:00
        tasks.push(
            cronClient.schedule("0 3 * * *", () => {
                runJob("dailyBenchmark", runBenchmarksFn);
            })
        );

        loggerInstance.info("Model scheduler started", {
            refreshIntervalMinutes: 30,
            benchmarkSchedule: "Daily at 03:00"
        });

        return controller;
    }

    async function stop() {
        if (isStopped) {
            return;
        }

        isStopped = true;

        for (const task of tasks) {
            task.stop();
        }

        tasks.length = 0;

        loggerInstance.info("Stopping model scheduler");

        await Promise.allSettled([...runningJobs.values()]);

        loggerInstance.info("Model scheduler stopped");
    }

    const controller = {
        start,
        stop
    };

    return controller;
}

function startModelScheduler() {
    return createModelScheduler().start();
}

module.exports = startModelScheduler;
module.exports.createModelScheduler = createModelScheduler;
