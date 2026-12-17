const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeStepDependencies, getStepDependencyError } = require("../../src/services/taskDependencies");

test("normalizes valid earlier-step dependencies", () => {
    assert.deepEqual(normalizeStepDependencies(undefined, 1), []);
    assert.deepEqual(normalizeStepDependencies([1, 2], 3), [1, 2]);
});

test("rejects forward, self, duplicate, and malformed dependencies", () => {
    for (const invalid of [[3], [2], [1, 1], ["1"], null]) {
        assert.throws(() => normalizeStepDependencies(invalid, 2), /invalid dependencies/i);
    }
});

test("validates persisted dependency references before execution", () => {
    assert.equal(getStepDependencyError([
        { stepNumber: 1, dependsOn: [] },
        { stepNumber: 2, dependsOn: [1] },
        { stepNumber: 3, dependsOn: [1, 2] }
    ]), null);
    assert.match(getStepDependencyError([
        { stepNumber: 1, dependsOn: [2] },
        { stepNumber: 2, dependsOn: [] }
    ]), /invalid dependencies/i);
});
