const createTaskWorker = require("./taskWorker");
const { logger } = require("./logger");
const hasUsableModel = require("./taskModelAvailability");

function isEmbeddedTaskWorkerEnabled(env = process.env) {
    return String(env.ENABLE_EMBEDDED_WORKER || "").toLowerCase() === "true";
}


function createEmbeddedTaskWorker({
    env = process.env,
    createWorker = options => createTaskWorker(options),
    loggerInstance = logger,
    hasUsableModel: modelAvailabilityCheck = hasUsableModel
} = {}) {
    const enabled = isEmbeddedTaskWorkerEnabled(env);
    let worker = null;
    let startAttempted = false;
    let stopPromise = null;

    function startAfterServerListen() {
        if (!enabled || startAttempted) return false;
        startAttempted = true;

        try {
            worker = createWorker({
                taskIdFilter: null,
                hasUsableModel: modelAvailabilityCheck
            });

            worker.start();

            loggerInstance.info("Embedded task worker started", {
                workerId: worker.getState?.().workerId || null
            });

            return true;
        } catch (error) {
            worker = null;
            loggerInstance.error(
                "Embedded task worker failed to start; API remains available",
                { error }
            );
            return false;
        }
    }

    function stop() {
        if (stopPromise) return stopPromise;
        if (!worker) return Promise.resolve({
            stopped: true,
            wasRunning: false
        });

        const activeWorker = worker;

        stopPromise = Promise.resolve()
            .then(() => activeWorker.stop())
            .then(result => ({ ...result, wasRunning: true }))
            .catch(error => {
                loggerInstance.error(
                    "Embedded task worker shutdown failed; continuing API shutdown",
                    { error }
                );
                return { stopped: false, wasRunning: true, error };
            });

        return stopPromise;
    }

    return {
        enabled,
        startAfterServerListen,
        stop,
        getState: () => ({
            enabled,
            startAttempted,
            started: Boolean(worker),
            workerId: worker?.getState?.().workerId || null
        })
    };
}


module.exports = createEmbeddedTaskWorker;
module.exports.createEmbeddedTaskWorker = createEmbeddedTaskWorker;
module.exports.isEmbeddedTaskWorkerEnabled = isEmbeddedTaskWorkerEnabled;
