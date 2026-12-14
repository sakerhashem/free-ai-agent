const test = require("node:test");
const assert = require("node:assert/strict");
const {
    hasUsableStepOutput,
    isValidFinalReport,
    getCompletedTaskIntegrityError
} = require("../../src/services/taskResultValidation");

test("accepts research output only when it contains usable evidence", () => {
    assert.equal(hasUsableStepOutput({ results: [] }, "web_search"), false);
    assert.equal(hasUsableStepOutput({ results: [{ title: "   " }] }, "web_search"), false);
    assert.equal(hasUsableStepOutput({ results: [{ title: "Source", url: "https://example.test" }] }, "web_search"), true);
    assert.equal(hasUsableStepOutput({}), false);
    assert.equal(hasUsableStepOutput({ success: false }), false);
    assert.equal(hasUsableStepOutput({ count: 0 }), false);
    assert.equal(hasUsableStepOutput({ analysis: "  " }), false);
    assert.equal(hasUsableStepOutput({ analysis: "Evidence" }), true);
});

test("requires a complete final report that preserves each completed step output", () => {
    const steps = [{ stepNumber: 1, status: "completed", toolName: "analyze_text", output: { analysis: "Evidence" } }];
    const report = {
        format: "task-final-report-v1",
        summary: "Summary",
        findings: [],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [{ stepNumber: 1, output: { analysis: "Evidence" } }]
    };
    assert.equal(isValidFinalReport(report, steps), true);
    assert.equal(isValidFinalReport({ ...report, stepResults: [] }, steps), false);
    assert.equal(isValidFinalReport({ ...report, stepResults: [{ stepNumber: 1, output: { analysis: "fabricated" } }] }, steps), false);
    assert.equal(isValidFinalReport(report, [{ ...steps[0], output: null }]), false);
});

test("reports completed task integrity failures for null results and incomplete steps", () => {
    const base = { status: "completed", steps: [{ stepNumber: 1, status: "completed", toolName: "analyze_text", output: { analysis: "Evidence" } }] };
    assert.match(getCompletedTaskIntegrityError({ ...base, result: null }), /valid final report/);
    assert.match(getCompletedTaskIntegrityError({ ...base, steps: [{ ...base.steps[0], status: "pending" }] }), /status pending/);
    assert.equal(getCompletedTaskIntegrityError({ ...base, result: {
        format: "task-final-report-v1", summary: "Summary", findings: [], comparisons: [],
        conclusions: [], missingInformation: [], stepResults: [{ stepNumber: 1, output: { analysis: "Evidence" } }]
    } }), null);
});
