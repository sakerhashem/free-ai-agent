const test = require("node:test");
const assert = require("node:assert/strict");
const { buildProjectReportContext } = require("../../src/services/projectReportContext");
const {
    signFinalReport,
    renderVerifiedClaimText,
    buildVerifiedSummary,
    buildClaimMissingInformation
} = require("../../src/services/taskResultValidation");

process.env.TASK_REPORT_HMAC_SECRET = "test-only-report-signing-secret-32-bytes-minimum";

function completedTask(id, title) {
    const step = { stepNumber: 1, status: "completed", toolName: "analyze_text", output: { analysis: "Stored result" } };
    const originalClaimText = "A verified historical finding from the earlier task.";
    const claimEvidence = [{
        claimId: "C1",
        claimText: renderVerifiedClaimText(originalClaimText, "insufficient_evidence"),
        originalClaimText,
        reportSection: "findings",
        reportIndex: 0,
        validationStatus: "insufficient_evidence",
        sourceUrls: [],
        evidenceQuotes: [],
        sourceAssessments: []
    }];
    const result = signFinalReport({
        format: "task-final-report-v2",
        taskId: id,
        summary: buildVerifiedSummary(claimEvidence),
        findings: [claimEvidence[0].claimText],
        comparisons: [],
        conclusions: [],
        missingInformation: buildClaimMissingInformation(claimEvidence),
        claimEvidenceVersion: 2,
        claimEvidence,
        claimEvidenceSnapshot: { sources: [] },
        stepResults: [{ stepNumber: 1, output: step.output }]
    });
    return { id, title, status: "completed", result, steps: [step] };
}

test("includes only completed, signed project reports and excludes the current task", () => {
    const previous = completedTask("previous", "Previous research");
    const current = completedTask("current", "Current task");
    const context = buildProjectReportContext({ tasks: [previous, current] }, { excludeTaskId: "current" });
    assert.match(context, /Previous research/);
    assert.match(context, /verified historical finding/);
    assert.doesNotMatch(context, /Current task/);
});

test("ignores incomplete, unsigned, and invalid reports", () => {
    const valid = completedTask("valid", "Valid report");
    const unsigned = completedTask("unsigned", "Unsigned report");
    unsigned.result.claimEvidenceSnapshot.claimEvidenceHmac = "0".repeat(64);
    const incomplete = { id: "incomplete", title: "Incomplete", status: "completed", result: valid.result, steps: [{ ...valid.steps[0], status: "pending" }] };
    const failed = { id: "failed", title: "Failed report", status: "failed", result: valid.result, steps: valid.steps };
    const context = buildProjectReportContext({ tasks: [valid, unsigned, incomplete, failed] });
    assert.match(context, /Valid report/);
    assert.doesNotMatch(context, /Unsigned report|Incomplete|Failed report/);
});

test("bounds report count and context length", () => {
    const tasks = Array.from({ length: 5 }, (_, index) => completedTask(`task-${index}`, `Report ${index}`, "A".repeat(500)));
    const context = buildProjectReportContext({ tasks }, { maxReports: 2, maxChars: 900 });
    assert.ok(context.length <= 900);
    assert.match(context, /Report 0/);
    assert.match(context, /Report 1/);
    assert.doesNotMatch(context, /Report 2/);
});
