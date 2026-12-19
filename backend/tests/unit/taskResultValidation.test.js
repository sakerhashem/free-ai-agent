const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const {
    hasUsableStepOutput,
    createStepOutputDigest,
    hasValidClaimEvidenceStructure,
    normalizeReportSourceUrl,
    claimEvidenceUrlsMatchSteps,
    isValidFinalReport,
    getCompletedTaskIntegrityError,
    signFinalReport,
    renderVerifiedClaimText,
    buildVerifiedSummary,
    buildClaimMissingInformation
} = require("../../src/services/taskResultValidation");

process.env.TASK_REPORT_HMAC_SECRET = "test-only-report-signing-secret-32-bytes-minimum";

function withClaimEvidenceSnapshot(report) {
    if (!report.claimEvidence) return report;
    const claimEvidence = report.claimEvidence.map(claim => {
        const originalClaimText = claim.originalClaimText || claim.claimText;
        const validationStatus = claim.validationStatus || "supported";
        return {
            ...claim,
            claimText: renderVerifiedClaimText(originalClaimText, validationStatus),
            originalClaimText,
            validationStatus,
            sourceUrls: claim.sourceUrls || [],
            evidenceQuotes: claim.evidenceQuotes || [],
            sourceAssessments: claim.sourceAssessments || (claim.sourceUrls || []).map(sourceUrl => ({
                sourceUrl,
                status: validationStatus
            }))
        };
    });
    const sources = [...new Set(claimEvidence.flatMap(claim => claim.sourceUrls))]
        .map(url => ({
            url,
            title: "Test source",
            provenance: [{ requestedUrl: url, redirectChain: [url] }],
            status: "retrieved",
            qualityStatus: "relevant",
            textTruncated: false,
            fragments: [...new Set(claimEvidence.flatMap(claim =>
                claim.evidenceQuotes
                    .filter(evidenceQuote => evidenceQuote.sourceUrl === url)
                    .map(evidenceQuote => evidenceQuote.quote)
            ))].map(text => ({ text }))
        }));
    const sections = ["findings", "comparisons", "conclusions"];
    for (const claim of claimEvidence) {
        if (sections.includes(claim.reportSection) && Array.isArray(report[claim.reportSection])) {
            report[claim.reportSection][claim.reportIndex] = claim.claimText;
        }
    }
    const snapshotReport = {
        ...report,
        format: "task-final-report-v2",
        summary: buildVerifiedSummary(claimEvidence),
        missingInformation: buildClaimMissingInformation(claimEvidence),
        claimEvidenceVersion: 2,
        claimEvidence,
        claimEvidenceSnapshot: {
            sources
        }
    };
    return signFinalReport(snapshotReport);
}

function reverseJsonKeyOrder(value) {
    if (Array.isArray(value)) return value.map(reverseJsonKeyOrder);
    if (!value || typeof value !== "object") return value;
    return Object.keys(value).reverse().reduce((result, key) => {
        result[key] = reverseJsonKeyOrder(value[key]);
        return result;
    }, {});
}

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
    assert.match(getCompletedTaskIntegrityError({ ...base, result: {
        format: "task-final-report-v1", summary: "Summary", findings: [], comparisons: [],
        conclusions: [], missingInformation: [], stepResults: [{ stepNumber: 1, output: { analysis: "Evidence" } }]
    } }), /not bound to this task/i);
});

test("allows legacy reports without claimEvidence", () => {
    const report = {
        format: "task-final-report-v1",
        summary: "Summary",
        findings: ["A legacy finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: []
    };

    assert.equal(hasValidClaimEvidenceStructure(report), true);
});

test("rejects new reports without claimEvidence or snapshot", () => {
    const report = {
        format: "task-final-report-v2",
        summary: "Summary",
        findings: ["A supported finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [{ stepNumber: 1, output: { analysis: "Evidence" } }],
        claimEvidenceVersion: 2
    };

    assert.equal(hasValidClaimEvidenceStructure(report), false);
    assert.equal(isValidFinalReport(report, [{
        stepNumber: 1,
        status: "completed",
        toolName: "analyze_text",
        output: { analysis: "Evidence" }
    }], {}), false);
});

test("accepts only explicitly versioned v2 claims and rejects v1 claims through the legacy route", () => {
    const report = withClaimEvidenceSnapshot({
        format: "task-final-report-v1",
        summary: "Summary",
        findings: ["A supported finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [],
        claimEvidence: [{
            claimId: "C1",
            claimText: "A supported finding.",
            reportSection: "findings",
            reportIndex: 0,
            sourceUrls: ["https://example.test/report"],
            evidenceQuotes: [{ sourceUrl: "https://example.test/report", quote: "A literal source quote." }]
        }]
    });

    assert.equal(hasValidClaimEvidenceStructure(report), true);
    assert.equal(hasValidClaimEvidenceStructure({ ...report, format: "task-final-report-v1" }), false);
    assert.equal(hasValidClaimEvidenceStructure({ ...report, claimEvidenceSnapshot: undefined }), false);
});

test("normalizes equivalent hosts and default ports without merging different source paths or queries", () => {
    const unicodeUrl = "https://bücher.example/Study/%72?edition=2";
    const punycodeUrl = "HTTPS://XN--BCHER-KVA.EXAMPLE:443/Study/%72?edition=2#section";
    assert.equal(normalizeReportSourceUrl(unicodeUrl), normalizeReportSourceUrl(punycodeUrl));
    assert.notEqual(
        normalizeReportSourceUrl(unicodeUrl),
        normalizeReportSourceUrl("https://xn--bcher-kva.example/Study/r?edition=2")
    );
    assert.notEqual(
        normalizeReportSourceUrl(unicodeUrl),
        normalizeReportSourceUrl("https://xn--bcher-kva.example/Study/%72/?edition=2")
    );
    assert.notEqual(
        normalizeReportSourceUrl(unicodeUrl),
        normalizeReportSourceUrl("https://xn--bcher-kva.example/Study/%72?edition=3")
    );

    const canonicalUrl = normalizeReportSourceUrl(unicodeUrl);
    const report = withClaimEvidenceSnapshot({
        format: "task-final-report-v2",
        summary: "Summary",
        findings: ["A supported finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [],
        claimEvidenceVersion: 2,
        claimEvidence: [{
            claimId: "C1",
            claimText: "A supported finding.",
            reportSection: "findings",
            reportIndex: 0,
            sourceUrls: [canonicalUrl],
            evidenceQuotes: [{
                sourceUrl: canonicalUrl,
                quote: "A literal source quote."
            }]
        }]
    });

    assert.equal(claimEvidenceUrlsMatchSteps(report, [{
        toolName: "web_search",
        output: { results: [{ url: punycodeUrl }] }
    }]), true);
    assert.equal(claimEvidenceUrlsMatchSteps(report, [{
        toolName: "web_search",
        output: { results: [{ url: "https://xn--bcher-kva.example/Study/%72?edition=3" }] }
    }]), false);

    const originalUrl = "https://example.test/redirect";
    const redirectedReport = signFinalReport({
        ...report,
        claimEvidenceSnapshot: {
            ...report.claimEvidenceSnapshot,
            sources: report.claimEvidenceSnapshot.sources.map(source => ({
                ...source,
                provenance: [{
                    requestedUrl: originalUrl,
                    redirectChain: [originalUrl, source.url]
                }]
            }))
        }
    });
    assert.equal(claimEvidenceUrlsMatchSteps(redirectedReport, [{
        toolName: "web_search",
        output: { results: [{ url: originalUrl }] }
    }]), true);
});

test("validates additive claimEvidence structure without source text", () => {
    const report = {
        format: "task-final-report-v1",
        summary: "Summary",
        findings: ["A supported finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [],
        claimEvidence: [{
            claimId: "C1",
            claimText: "A supported finding.",
            reportSection: "findings",
            reportIndex: 0,
            sourceUrls: ["https://example.test/report"],
            evidenceQuotes: [{
                sourceUrl: "https://example.test/report",
                quote: "A literal source quote."
            }]
        }]
    };

    const snapshotReport = withClaimEvidenceSnapshot(report);
    assert.equal(hasValidClaimEvidenceStructure(snapshotReport), true);
    assert.equal(hasValidClaimEvidenceStructure({
        ...snapshotReport,
        claimEvidence: [{ ...snapshotReport.claimEvidence[0], validationStatus: "untrusted" }]
    }), false);
    assert.equal(hasValidClaimEvidenceStructure({
        ...snapshotReport,
        claimEvidence: [{ ...snapshotReport.claimEvidence[0], reportIndex: 1 }]
    }), false);
    assert.equal(hasValidClaimEvidenceStructure({
        ...snapshotReport,
        claimEvidence: []
    }), false);
});

test("rejects extra fields, duplicate quotes, invalid URLs and invalid types in stored claimEvidence", () => {
    const report = {
        format: "task-final-report-v1",
        summary: "Summary",
        findings: ["A supported finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [],
        claimEvidence: [{
            claimId: "C1",
            claimText: "A supported finding.",
            reportSection: "findings",
            reportIndex: 0,
            sourceUrls: ["https://example.test/report"],
            evidenceQuotes: [{
                sourceUrl: "https://example.test/report",
                quote: "A literal source quote."
            }]
        }]
    };

    const snapshotReport = withClaimEvidenceSnapshot(report);
    assert.equal(hasValidClaimEvidenceStructure({
        ...snapshotReport,
        claimEvidence: [{
            ...snapshotReport.claimEvidence[0],
            evidenceQuotes: [{
                ...snapshotReport.claimEvidence[0].evidenceQuotes[0],
                unexpected: true
            }]
        }]
    }), false);
    assert.equal(hasValidClaimEvidenceStructure({
        ...snapshotReport,
        claimEvidence: [{
            ...snapshotReport.claimEvidence[0],
            sourceUrls: [
                "https://example.test/report",
                "HTTPS://EXAMPLE.TEST:443/report"
            ]
        }]
    }), false);
    assert.equal(hasValidClaimEvidenceStructure({
        ...snapshotReport,
        claimEvidence: [{
            ...snapshotReport.claimEvidence[0],
            sourceUrls: ["javascript:alert(1)"]
        }]
    }), false);
    assert.equal(hasValidClaimEvidenceStructure({
        ...snapshotReport,
        claimEvidence: [{
            ...snapshotReport.claimEvidence[0],
            evidenceQuotes: [{
                sourceUrl: "https://example.test/report",
                quote: 123
            }]
        }]
    }), false);
});

test("allows the same quote for different claims but rejects duplicate quotes within one claim", () => {
    const report = {
        format: "task-final-report-v1",
        summary: "Summary",
        findings: ["A first finding.", "A second finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [],
        claimEvidence: [
            {
                claimId: "C1",
                claimText: "A first finding.",
                reportSection: "findings",
                reportIndex: 0,
                sourceUrls: ["https://example.test/report"],
                evidenceQuotes: [{
                    sourceUrl: "https://example.test/report",
                    quote: "A literal source quote."
                }]
            },
            {
                claimId: "C2",
                claimText: "A second finding.",
                reportSection: "findings",
                reportIndex: 1,
                sourceUrls: ["https://example.test/report"],
                evidenceQuotes: [{
                    sourceUrl: "https://example.test/report",
                    quote: "A literal source quote."
                }]
            }
        ]
    };

    const snapshotReport = withClaimEvidenceSnapshot(report);
    assert.equal(hasValidClaimEvidenceStructure(snapshotReport), true);
    assert.equal(hasValidClaimEvidenceStructure({
        ...snapshotReport,
        claimEvidence: [
            {
                ...snapshotReport.claimEvidence[0],
                evidenceQuotes: [
                    snapshotReport.claimEvidence[0].evidenceQuotes[0],
                    snapshotReport.claimEvidence[0].evidenceQuotes[0]
                ]
            },
            snapshotReport.claimEvidence[1]
        ]
    }), false);

    assert.equal(hasValidClaimEvidenceStructure({
        ...snapshotReport,
        claimEvidence: [
            {
                ...snapshotReport.claimEvidence[0],
                evidenceQuotes: [
                    snapshotReport.claimEvidence[0].evidenceQuotes[0],
                    {
                        sourceUrl: "https://example.test/report",
                        quote: "A literal  source quote."
                    }
                ]
            },
            snapshotReport.claimEvidence[1]
        ]
    }), false);

    const contradictedClaim = {
        ...snapshotReport.claimEvidence[0],
        claimText: "Conflicting evidence; no conclusion: A first finding.",
        validationStatus: "contradicted",
        evidenceQuotes: [],
        sourceAssessments: [{
            sourceUrl: "https://example.test/report",
            status: "contradicted"
        }]
    };
    const noContradictionQuote = signFinalReport({
        ...snapshotReport,
        findings: [contradictedClaim.claimText, snapshotReport.findings[1]],
        claimEvidence: [contradictedClaim, snapshotReport.claimEvidence[1]],
        summary: buildVerifiedSummary([contradictedClaim, snapshotReport.claimEvidence[1]]),
        missingInformation: buildClaimMissingInformation([contradictedClaim, snapshotReport.claimEvidence[1]])
    });
    assert.equal(hasValidClaimEvidenceStructure(noContradictionQuote), false);
});

test("rejects changed claimEvidence or source snapshots", () => {
    const claimEvidence = [{
        claimId: "C1",
        claimText: "A supported finding.",
        reportSection: "findings",
        reportIndex: 0,
        sourceUrls: ["https://example.test/report"],
        evidenceQuotes: [{
            sourceUrl: "https://example.test/report",
            quote: "A literal source quote."
        }]
    }];
    const sources = [{
        url: "https://example.test/report",
        text: "A literal source quote."
    }];
    const report = withClaimEvidenceSnapshot({
        format: "task-final-report-v2",
        summary: "Summary",
        findings: ["A supported finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [],
        claimEvidenceVersion: 2,
        claimEvidence,
        claimEvidenceSnapshot: { sources }
    });
    const snapshot = report.claimEvidenceSnapshot;

    assert.equal(hasValidClaimEvidenceStructure(report), true);
    assert.equal(hasValidClaimEvidenceStructure({
        ...report,
        summary: "A substituted narrative."
    }), false);
    assert.equal(hasValidClaimEvidenceStructure({
        ...report,
        claimEvidence: [{ ...claimEvidence[0], claimText: "A changed finding." }]
    }), false);
    const changedSources = [{ url: "https://example.test/report", text: "A different source quote." }];
    assert.equal(hasValidClaimEvidenceStructure({
        ...report,
        claimEvidenceSnapshot: {
            ...snapshot,
            sources: changedSources
        }
    }), false);
});

test("rejects duplicate snapshot source URLs", () => {
    const report = withClaimEvidenceSnapshot({
        format: "task-final-report-v2",
        summary: "Summary",
        findings: ["A supported finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [],
        claimEvidence: [{
            claimId: "C1",
            claimText: "A supported finding.",
            reportSection: "findings",
            reportIndex: 0,
            sourceUrls: ["https://example.test/report"],
            evidenceQuotes: [{
                sourceUrl: "https://example.test/report",
                quote: "A literal source quote."
            }]
        }]
    });
    const duplicateSourceReport = signFinalReport({
        ...report,
        claimEvidenceSnapshot: {
            ...report.claimEvidenceSnapshot,
            sources: [
                ...report.claimEvidenceSnapshot.sources,
                report.claimEvidenceSnapshot.sources[0]
            ]
        }
    });

    assert.equal(hasValidClaimEvidenceStructure(report), true);
    assert.equal(hasValidClaimEvidenceStructure(duplicateSourceReport), false);
});

test("rejects unbound reports for task-aware validation while preserving historical readability", () => {
    const step = {
        stepNumber: 1,
        status: "completed",
        toolName: "web_search",
        output: {
            results: [{ title: "Test source", url: "https://example.test/report" }]
        }
    };
    const common = {
        format: "task-final-report-v2",
        summary: "Summary",
        findings: ["A supported finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [{
            stepNumber: 1,
            output: step.output
        }],
        claimEvidence: [{
            claimId: "C1",
            claimText: "A supported finding.",
            reportSection: "findings",
            reportIndex: 0,
            sourceUrls: ["https://example.test/report"],
            evidenceQuotes: [{
                sourceUrl: "https://example.test/report",
                quote: "A literal source quote."
            }]
        }]
    };
    const boundReport = withClaimEvidenceSnapshot({
        ...common,
        taskId: "task-a"
    });

    assert.equal(isValidFinalReport(boundReport, [step], { id: "task-a" }), true);
    assert.equal(isValidFinalReport(boundReport, [step], { id: "task-b" }), false);
    assert.equal(isValidFinalReport(boundReport, [step]), false);
    assert.equal(hasValidClaimEvidenceStructure({
        ...boundReport,
        taskId: "task-b"
    }), false);

    const preBindingReport = withClaimEvidenceSnapshot(common);
    assert.equal(Object.hasOwn(preBindingReport, "taskId"), false);
    assert.equal(isValidFinalReport(preBindingReport, [step]), true);
    assert.equal(isValidFinalReport(preBindingReport, [step], { id: "task-a" }), false);
    assert.equal(isValidFinalReport(preBindingReport, [step], { id: "task-b" }), false);

    const legacyReport = {
        format: "task-final-report-v1",
        summary: "Historical summary",
        findings: ["Historical finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [{ stepNumber: 1, output: step.output }]
    };
    assert.equal(isValidFinalReport(legacyReport, [step]), true);
    assert.equal(isValidFinalReport(legacyReport, [step], { id: "task-b" }), false);
    assert.match(getCompletedTaskIntegrityError({
        id: "task-b",
        status: "completed",
        result: legacyReport,
        steps: [step]
    }), /not bound to this task/i);
});

test("rejects a changed claim and snapshot even when an ordinary SHA-256 digest is recomputed", () => {
    const report = withClaimEvidenceSnapshot({
        format: "task-final-report-v2",
        summary: "Summary",
        findings: ["A supported finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [],
        claimEvidence: [{
            claimId: "C1",
            claimText: "A supported finding.",
            reportSection: "findings",
            reportIndex: 0,
            sourceUrls: ["https://example.test/report"],
            evidenceQuotes: [{ sourceUrl: "https://example.test/report", quote: "A literal source quote." }]
        }]
    });
    const claimEvidence = [{
        ...report.claimEvidence[0],
        claimText: "An attacker altered this claim.",
        evidenceQuotes: [{
            sourceUrl: "https://example.test/report",
            quote: "An attacker altered this quote."
        }]
    }];
    const sources = [{
        url: "https://example.test/report",
        text: "An attacker altered this quote."
    }];
    const ordinaryDigest = createHash("sha256")
        .update(JSON.stringify({ claimEvidence, sources }))
        .digest("hex");
    const forged = {
        ...report,
        findings: ["An attacker altered this claim."],
        claimEvidence,
        claimEvidenceSnapshot: {
            sources,
            claimEvidenceHmac: ordinaryDigest
        }
    };

    assert.equal(hasValidClaimEvidenceStructure(forged), false);
});

test("keeps HMAC verification stable across JSON object key reordering", () => {
    const report = withClaimEvidenceSnapshot({
        format: "task-final-report-v2",
        summary: "Summary",
        findings: ["A supported finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [],
        claimEvidence: [{
            claimId: "C1",
            claimText: "A supported finding.",
            reportSection: "findings",
            reportIndex: 0,
            sourceUrls: ["https://example.test/report"],
            evidenceQuotes: [{ sourceUrl: "https://example.test/report", quote: "A literal source quote." }]
        }]
    });

    assert.equal(hasValidClaimEvidenceStructure(reverseJsonKeyOrder(report)), true);
});

test("rejects v2 evidence when the signing secret is missing or invalid", () => {
    const report = withClaimEvidenceSnapshot({
        format: "task-final-report-v2",
        summary: "Summary",
        findings: ["A supported finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [],
        claimEvidence: [{
            claimId: "C1",
            claimText: "A supported finding.",
            reportSection: "findings",
            reportIndex: 0,
            sourceUrls: ["https://example.test/report"],
            evidenceQuotes: [{ sourceUrl: "https://example.test/report", quote: "A literal source quote." }]
        }]
    });
    const secret = process.env.TASK_REPORT_HMAC_SECRET;
    delete process.env.TASK_REPORT_HMAC_SECRET;
    try {
        assert.equal(hasValidClaimEvidenceStructure(report), false);
        process.env.TASK_REPORT_HMAC_SECRET = "too-short";
        assert.equal(hasValidClaimEvidenceStructure(report), false);
    } finally {
        process.env.TASK_REPORT_HMAC_SECRET = secret;
    }
});

test("enforces serialized report and snapshot size limits", () => {
    const validReport = withClaimEvidenceSnapshot({
        format: "task-final-report-v2",
        summary: "Summary",
        findings: ["A supported finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [],
        claimEvidence: [{
            claimId: "C1",
            claimText: "A supported finding.",
            reportSection: "findings",
            reportIndex: 0,
            sourceUrls: ["https://example.test/report"],
            evidenceQuotes: [{ sourceUrl: "https://example.test/report", quote: "A literal source quote." }]
        }]
    });
    const sourceTooLong = [{
        url: "https://example.test/report",
        text: "x".repeat(1201)
    }];
    assert.equal(hasValidClaimEvidenceStructure({
        ...validReport,
        claimEvidenceSnapshot: {
            sources: sourceTooLong,
            claimEvidenceHmac: validReport.claimEvidenceSnapshot.claimEvidenceHmac
        }
    }), false);

    const step = {
        stepNumber: 1,
        status: "completed",
        toolName: "analyze_text",
        output: { analysis: "Evidence" }
    };
    const legacy = {
        format: "task-final-report-v1",
        summary: "x".repeat(17 * 1024),
        findings: [],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [{ stepNumber: 1, output: step.output }]
    };
    assert.equal(isValidFinalReport(legacy, [step]), false);
});

test("requires persisted claim URLs to exist in original search results", () => {
    const claimEvidence = [{
        claimId: "C1",
        claimText: "A supported finding.",
        reportSection: "findings",
        reportIndex: 0,
        sourceUrls: ["https://example.test/report"],
        evidenceQuotes: [{
            sourceUrl: "https://example.test/report",
            quote: "A literal source quote."
        }]
    }];
    const sources = [{
        url: "https://example.test/report",
        text: "A literal source quote."
    }];
    const report = withClaimEvidenceSnapshot({
        format: "task-final-report-v2",
        summary: "Summary",
        findings: ["A supported finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [],
        claimEvidenceVersion: 2,
        claimEvidence,
        claimEvidenceSnapshot: { sources }
    });
    const steps = [{
        stepNumber: 1,
        status: "completed",
        toolName: "web_search",
        output: {
            results: [{ title: "Report", url: "https://example.test/report" }]
        }
    }];

    assert.equal(claimEvidenceUrlsMatchSteps(report, steps), true);
    assert.equal(claimEvidenceUrlsMatchSteps(report, [{
        ...steps[0],
        output: { results: [{ title: "Other", url: "https://example.test/other" }] }
    }]), false);
});


test("validates compact step output digests without embedding stored outputs", () => {
    const output = { analysis: "Stored evidence", nested: { count: 3 } };
    const digest = createStepOutputDigest(output);
    assert.match(digest, /^[a-f0-9]{64}$/);
    assert.equal(digest, createStepOutputDigest(output));
    assert.notEqual(digest, createStepOutputDigest({ ...output, nested: { count: 4 } }));
});
