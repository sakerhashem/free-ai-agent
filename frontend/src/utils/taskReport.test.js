import test from "node:test";
import assert from "node:assert/strict";

import {
    getRenderableTaskReport,
    getReportClaim,
    safeSourceUrl
} from "./taskReport.js";

test("renders legacy v1 reports only with valid or explicitly legacy integrity", () => {
    const report = {
        format: "task-final-report-v1",
        findings: []
    };

    assert.equal(
        getRenderableTaskReport({
            result: report,
            integrity: { valid: true }
        }),
        report
    );

    assert.equal(
        getRenderableTaskReport({
            result: report,
            integrity: {
                valid: false,
                status: "legacy-unverified"
            }
        }),
        report
    );

    assert.equal(
        getRenderableTaskReport({
            result: report,
            integrity: { valid: false }
        }),
        null
    );

    assert.equal(
        getRenderableTaskReport({ result: report }),
        null
    );
});

test("renders v2 only with valid backend integrity and the required structure", () => {
    const report = {
        format: "task-final-report-v2",
        claimEvidenceVersion: 2,
        claimEvidence: [],
        claimEvidenceSnapshot: {
            sources: [],
            claimEvidenceHmac: "a".repeat(64)
        }
    };

    assert.equal(
        getRenderableTaskReport({
            result: report,
            integrity: { valid: true }
        }),
        report
    );

    assert.equal(
        getRenderableTaskReport({
            result: report,
            integrity: { valid: false }
        }),
        null
    );

    assert.equal(
        getRenderableTaskReport({
            result: report,
            integrity: {
                valid: false,
                status: "legacy-unverified"
            }
        }),
        null
    );

    assert.equal(
        getRenderableTaskReport({
            result: { ...report, taskId: "task-a" },
            integrity: {
                valid: false,
                status: "legacy-unverified"
            }
        }),
        null
    );

    assert.equal(
        getRenderableTaskReport({
            result: { ...report, format: "task-final-report-v3" },
            integrity: { valid: true }
        }),
        null
    );

    assert.equal(
        getRenderableTaskReport({
            result: { ...report, claimEvidence: undefined },
            integrity: { valid: true }
        }),
        null
    );

    assert.equal(
        getRenderableTaskReport({
            result: {
                ...report,
                claimEvidenceSnapshot: {
                    ...report.claimEvidenceSnapshot,
                    claimEvidenceHmac: "invalid"
                }
            },
            integrity: { valid: true }
        }),
        null
    );
});

test("binds claim data to its exact report item and accepts only safe HTTP citations", () => {
    const claim = {
        reportSection: "findings",
        reportIndex: 0
    };

    assert.equal(
        getReportClaim({ claimEvidence: [claim] }, "findings", 0),
        claim
    );

    assert.equal(
        getReportClaim({ claimEvidence: [claim] }, "conclusions", 0),
        null
    );

    assert.equal(
        safeSourceUrl("https://example.com/report"),
        "https://example.com/report"
    );

    assert.equal(
        safeSourceUrl("javascript:alert(1)"),
        null
    );

    assert.equal(
        safeSourceUrl("https://user:pass@example.com"),
        null
    );
});

test("exports software execution reports with a clear verification disclaimer and step list", async () => {
    const { buildTaskReportMarkdown } = await import("./taskReport.js");
    const markdown = buildTaskReportMarkdown({
        reportType: "software_execution",
        summary: "Two workspace operations completed.",
        stepResults: [
            { stepNumber: 1, title: "Update implementation", toolName: "workspace_edit" },
            { stepNumber: 2, title: "Run checks", toolName: "workspace_command" }
        ]
    }, "Software task");

    assert.match(markdown, /## Execution record/);
    assert.match(markdown, /not independent verification/i);
    assert.match(markdown, /1\. Update implementation \(workspace edit\)/);
    assert.match(markdown, /2\. Run checks \(workspace command\)/);
});
