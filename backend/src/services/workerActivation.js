function isStandaloneTaskWorkerEnabled(env = process.env) {
    return String(env.ENABLE_STANDALONE_TASK_WORKER || "").toLowerCase() === "true";
}

module.exports = {
    isStandaloneTaskWorkerEnabled
};
