import test from "node:test";
import assert from "node:assert/strict";
import { buildTaskReportMarkdown } from "../src/utils/taskReport.js";

test("exports verified claims with evidence status, quotes, and source links", () => {
    const markdown = buildTaskReportMarkdown({
        summary: "A concise summary.",
        findings: ["The policy sets a clear limit."],
        comparisons: [],
        conclusions: ["The provider is suitable."],
        missingInformation: ["Current regional pricing was unavailable."],
        claimEvidence: [{
            reportSection: "findings",
            reportIndex: 0,
            validationStatus: "supported",
            evidenceQuotes: [{ quote: "The limit is clearly stated." }],
            sourceUrls: ["https://example.test/policy"]
        }],
        claimEvidenceSnapshot: { sources: [{ url: "https://example.test/policy" }] }
    }, "Policy research");

    assert.match(markdown, /^# Policy research/m);
    assert.match(markdown, /## Findings/);
    assert.match(markdown, /Evidence status: supported/);
    assert.match(markdown, /The limit is clearly stated/);
    assert.match(markdown, /https:\/\/example\.test\/policy/);
    assert.match(markdown, /## Missing information/);
});

test("does not export unsafe source URLs or malformed report values", () => {
    const markdown = buildTaskReportMarkdown({
        summary: "A safe summary.",
        findings: [],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        claimEvidence: [{
            reportSection: "findings",
            reportIndex: 0,
            sourceUrls: ["javascript:alert(1)", "https://user:pass@example.test/private"]
        }],
        claimEvidenceSnapshot: { sources: [{ url: "file:///etc/passwd" }] }
    });

    assert.doesNotMatch(markdown, /javascript:/);
    assert.doesNotMatch(markdown, /user:pass/);
    assert.doesNotMatch(markdown, /file:\/\//);
    assert.equal(buildTaskReportMarkdown(null), "");
});

test("supports legacy reports without claim evidence", () => {
    const markdown = buildTaskReportMarkdown({
        summary: "Legacy summary.",
        findings: ["A historic finding."],
        stepResults: [{ toolName: "web_search", output: { results: [{ url: "https://legacy.example/source" }] } }]
    });

    assert.match(markdown, /Legacy summary/);
    assert.match(markdown, /A historic finding/);
});
