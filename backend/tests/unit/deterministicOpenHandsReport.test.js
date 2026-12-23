const test = require("node:test");
const assert = require("node:assert/strict");

const {
    createDeterministicExecutionReport
} = require("../../src/services/taskReportService");
const {
    isValidFinalReport,
    createStepOutputDigest
} = require("../../src/services/taskResultValidation");

test("deterministic software execution report is signed and bound to persisted workspace outputs", () => {
    const previousSecret = process.env.TASK_REPORT_HMAC_SECRET;
    process.env.TASK_REPORT_HMAC_SECRET = "test-deterministic-openhands-report-secret";

    try {
        const task = {
            id: "task-software-report-1",
            title: "Implement a small software change",
            description: "Update the application workspace.",
            plan: { taskClassification: { category: "software_development" } }
        };
        const steps = [
            {
                id: "step-1",
                stepNumber: 1,
                title: "Update implementation",
                toolName: "workspace_edit",
                status: "completed",
                output: { summary: "Updated the requested source file." }
            },
            {
                id: "step-2",
                stepNumber: 2,
                title: "Run focused checks",
                toolName: "workspace_command",
                status: "completed",
                output: { summary: "The focused command completed successfully.", exitCode: 0 }
            }
        ];

        const report = createDeterministicExecutionReport(task, steps, {
            now: () => new Date("2026-12-23T20:00:00.000Z")
        });

        assert.equal(report.reportType, "software_execution");
        assert.equal(report.provider, null);
        assert.equal(report.model, null);
        assert.equal(report.findings.length, 2);
        assert.match(report.findings[0], /Updated the requested source file/);
        assert.deepEqual(report.claimEvidence, []);
        assert.deepEqual(report.claimEvidenceSnapshot.sources, []);
        assert.equal(report.stepResults[0].outputDigest, createStepOutputDigest(steps[0].output));
        assert.equal(isValidFinalReport(report, steps, task), true);

        const tampered = { ...report, findings: [...report.findings, "Unverified extra claim."] };
        assert.equal(isValidFinalReport(tampered, steps, task), false);
    } finally {
        if (previousSecret === undefined) delete process.env.TASK_REPORT_HMAC_SECRET;
        else process.env.TASK_REPORT_HMAC_SECRET = previousSecret;
    }
});

test("deterministic software execution report rejects non-workspace and incomplete steps", () => {
    const previousSecret = process.env.TASK_REPORT_HMAC_SECRET;
    process.env.TASK_REPORT_HMAC_SECRET = "test-deterministic-openhands-report-secret";

    try {
        const task = {
            id: "task-software-report-2",
            plan: { taskClassification: { category: "software_development" } }
        };
        assert.throws(() => createDeterministicExecutionReport(task, [{
            stepNumber: 1,
            title: "Search the web",
            toolName: "web_search",
            status: "completed",
            output: { results: [{ title: "A result", url: "https://example.com" }] }
        }]), /only available for completed OpenHands workspace tasks/);

        assert.throws(() => createDeterministicExecutionReport(task, [{
            stepNumber: 1,
            title: "Edit source",
            toolName: "workspace_edit",
            status: "running",
            output: { summary: "Not finished." }
        }]), /only available for completed OpenHands workspace tasks/);
    } finally {
        if (previousSecret === undefined) delete process.env.TASK_REPORT_HMAC_SECRET;
        else process.env.TASK_REPORT_HMAC_SECRET = previousSecret;
    }
});
