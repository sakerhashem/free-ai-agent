const test = require("node:test");
const assert = require("node:assert/strict");
const { getProviderRequestGate } = require("../../src/services/modelClient");

test("serializes concurrent requests to the same AI provider", async () => {
    const gate = getProviderRequestGate(`test-provider-${Date.now()}`);
    let active = 0;
    let maximumActive = 0;
    const operation = async () => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await new Promise(resolve => setImmediate(resolve));
        active -= 1;
    };

    await Promise.all([gate.run(operation), gate.run(operation), gate.run(operation)]);
    assert.equal(maximumActive, 1);
});
