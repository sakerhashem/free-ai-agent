const test = require("node:test");
const assert = require("node:assert/strict");
const { isStandaloneTaskWorkerEnabled } = require("../../src/services/workerActivation");

test("standalone worker is disabled by default", () => {
    assert.equal(isStandaloneTaskWorkerEnabled({}), false);
    assert.equal(isStandaloneTaskWorkerEnabled({ ENABLE_STANDALONE_TASK_WORKER: "" }), false);
    assert.equal(isStandaloneTaskWorkerEnabled({ ENABLE_STANDALONE_TASK_WORKER: "false" }), false);
});

test("standalone worker requires an explicit true value", () => {
    assert.equal(isStandaloneTaskWorkerEnabled({ ENABLE_STANDALONE_TASK_WORKER: "true" }), true);
    assert.equal(isStandaloneTaskWorkerEnabled({ ENABLE_STANDALONE_TASK_WORKER: "TRUE" }), true);
    assert.equal(isStandaloneTaskWorkerEnabled({ ENABLE_STANDALONE_TASK_WORKER: "yes" }), false);
    assert.equal(isStandaloneTaskWorkerEnabled({ ENABLE_STANDALONE_TASK_WORKER: "1" }), false);
});
