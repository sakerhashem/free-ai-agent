const test = require("node:test");
const assert = require("node:assert/strict");
const validateAgentMessages = require("../../src/services/validateAgentMessages");
const { runModelFallback } = require("../../src/services/aiAgent");
const { normalizeEvidenceText: normalizeVerifierText } = require("../../src/services/claimVerificationService");
const {
    hasValidClaimEvidenceStructure,
    isValidFinalReport,
    signFinalReport,
    renderVerifiedClaimText,
    buildVerifiedSummary,
    buildClaimMissingInformation
} = require("../../src/services/taskResultValidation");
const {
    createTaskReportService: createTaskReportServiceWithDefaults,
    parseReport,
    buildEvidenceMessages,
    validateReportSources,
    normalizeSourceUrl,
    normalizeEvidenceText,
    buildValidatedSourceMap,
    validateClaimSourceUrls,
    validateClaimEvidence,
    validateAllClaims,
    validateNarrativeEvidence,
    collectSearchSourceUrls,
    collectExtractedSourceUrls,
    selectEvidenceSources,
    collectEvidenceSourceUrls,
    buildClaimEvidenceSnapshot,
    validateVerificationResults,
    buildRepairMessages
} = require("../../src/services/taskReportService");

process.env.TASK_REPORT_HMAC_SECRET = "test-only-report-signing-secret-32-bytes-minimum";

const TEST_SOURCE_URL = "https://example.test/evidence";
const TEST_SOURCE_TEXT = "Evidence text.";

function withClaimEvidence(response, sourceUrl, quote) {
    const responseText = typeof response?.answer === "string"
        ? response.answer
        : typeof response?.text === "string"
            ? response.text
            : null;
    if (!responseText) return response;

    const cleanedText = responseText
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "");
    let parsed;
    try {
        parsed = JSON.parse(cleanedText);
    } catch {
        return response;
    }

    const sections = ["findings", "comparisons", "conclusions"];
    const claims = sections.flatMap(section =>
        (Array.isArray(parsed[section]) ? parsed[section] : []).map((claimText, reportIndex) => ({
            claimId: `C${section}-${reportIndex}`,
            claimText,
            reportSection: section,
            reportIndex,
            sourceUrls: sourceUrl ? [sourceUrl] : [],
            evidenceQuotes: sourceUrl ? [{ sourceUrl, quote }] : []
        }))
    );
    parsed.summary = claims.length > 0
        ? claims[0].claimText
        : "Insufficient evidence.";

    const updated = JSON.stringify({ ...parsed, claimEvidence: claims });
    return typeof response?.answer === "string"
        ? { ...response, answer: updated }
        : { ...response, text: updated };
}

test("passes claimText through to the claim verifier input", () => {
    const sourceUrl = TEST_SOURCE_URL;
    const sourceEvidence = [{
        url: sourceUrl,
        requestedUrl: sourceUrl,
        redirectChain: [sourceUrl],
        status: "retrieved",
        qualityStatus: "relevant",
        textTruncated: false,
        text: TEST_SOURCE_TEXT
    }];
    const report = {
        summary: "A concise evidence-backed summary.",
        findings: ["The source contains evidence."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        claimEvidence: [{
            claimId: "C1",
            claimText: "The source contains evidence.",
            reportSection: "findings",
            reportIndex: 0,
            sourceUrls: [sourceUrl],
            evidenceQuotes: []
        }]
    };

    const [candidate] = validateAllClaims(report, sourceEvidence);
    assert.equal(candidate.claimText, "The source contains evidence.");
    assert.equal(candidate.originalClaimText, "The source contains evidence.");
    assert.deepEqual(candidate.sourceUrls, [sourceUrl]);
});
const createTaskReportService = options => {
    let sourceUrl;
    const claimQuote = options.claimQuote || TEST_SOURCE_TEXT;
    const customFetchSources = options.fetchSources;
    const originalSummarize = options.summarize;
    const customVerifyClaims = options.verifyClaims;
    const createReport = createTaskReportServiceWithDefaults({
        ...options,
        fetchSources: async sources => {
            sourceUrl = sources[0]?.url;
            const fetched = customFetchSources
                ? await customFetchSources(sources)
                : sources.map(source => ({
                    ...source,
                    status: "retrieved",
                    qualityStatus: "relevant",
                    text: TEST_SOURCE_TEXT
                }));
            sourceUrl = fetched[0]?.url || sourceUrl;
            return fetched.map((source, index) => {
                const requestedUrl = source.requestedUrl || sources[index]?.url || source.url;
                const redirectChain = source.redirectChain ||
                    (requestedUrl === source.url ? [requestedUrl] : [requestedUrl, source.url]);
                return {
                    ...source,
                    requestedUrl,
                    redirectChain,
                    textTruncated: source.textTruncated ?? false
                };
            });
        },
        summarize: async (messages, modelOptions) => {
            const response = await originalSummarize(messages, modelOptions);
            return withClaimEvidence(response, sourceUrl, claimQuote);
        },
        verifyClaims: customVerifyClaims || (async (claims, sourceMap) => claims.map(claim => {
            const evidence = claim.sourceUrls.map(url => {
                const text = normalizeVerifierText(sourceMap.get(url)?.text || "");
                const supported = text.length >= 12;
                return {
                    sourceUrl: url,
                    status: supported ? "supported" : "insufficient_evidence",
                    ...(supported ? { quote: text.slice(0, Math.min(text.length, 200)) } : {})
                };
            });
            return {
                claimId: claim.claimId,
                validationStatus: "supported",
                sourceAssessments: evidence.map(({ sourceUrl, status }) => ({ sourceUrl, status })),
                evidenceQuotes: evidence
                    .filter(item => item.quote)
                    .map(({ sourceUrl, quote }) => ({ sourceUrl, quote }))
            };
        }))
    });

    return async (receivedTask, steps) => {
        const hasWebSearch = steps.some(step => step.toolName === "web_search");
        const canAddTestSource = steps.length > 0 &&
            steps.every(step => step.status === "completed" && step.output && Object.keys(step.output).length > 0);
        const preparedSteps = hasWebSearch || !canAddTestSource
            ? steps
            : [
                ...steps,
                {
                    stepNumber: steps.length + 1,
                    status: "completed",
                    title: "Evidence source",
                    toolName: "web_search",
                    output: {
                        results: [{
                            title: "Test evidence",
                            url: TEST_SOURCE_URL,
                            snippet: "Test evidence"
                        }]
                    }
                }
            ];

        const preparedTask = typeof receivedTask?.id === "string"
            ? receivedTask
            : { ...receivedTask, id: task.id };
        return createReport(preparedTask, preparedSteps);
    };
};

test("provides an explicit canonical validated source URL allowlist to the report model", () => {
    const requestedUrl = "https://example.test/redirect";
    const finalUrl = "https://example.test/final-evidence";
    const messages = buildEvidenceMessages(
        task,
        [],
        [],
        [{
            title: "Validated evidence",
            url: finalUrl,
            requestedUrl,
            redirectChain: [requestedUrl, finalUrl],
            status: "retrieved",
            qualityStatus: "relevant",
            text: "The retrieved source contains relevant evidence."
        }]
    );

    assert.equal(
        messages.some(message =>
            message.content.includes("Validated source URL allowlist") &&
            message.content.includes(finalUrl) &&
            !message.content.includes('"https://example.test/redirect"')
        ),
        true
    );
});

const task = {
    id: "task-1",
    title: "Compare insulation options",
    description: "Research stored results only"
};

const CLAIM_URL = "https://example.test/report";
const CLAIM_QUOTE = "Seller fees are documented in this report.";

function claimFixture(overrides = {}) {
    return {
        claimId: "C1",
        claimText: "Seller fees are documented.",
        reportSection: "findings",
        reportIndex: 0,
        sourceUrls: [CLAIM_URL],
        evidenceQuotes: [{
            sourceUrl: CLAIM_URL,
            quote: CLAIM_QUOTE
        }],
        ...overrides
    };
}

function claimReport(claimEvidence = [claimFixture()]) {
    return {
        summary: "The report contains a verified finding.",
        findings: ["Seller fees are documented."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        claimEvidence
    };
}

function verifiedClaimFixture(overrides = {}) {
    const originalClaimText = overrides.originalClaimText || "Seller fees are documented.";
    const validationStatus = overrides.validationStatus || "supported";
    const sourceUrls = overrides.sourceUrls || [CLAIM_URL];
    return {
        claimId: "C1",
        claimText: renderVerifiedClaimText(originalClaimText, validationStatus),
        originalClaimText,
        reportSection: "findings",
        reportIndex: 0,
        validationStatus,
        sourceUrls,
        evidenceQuotes: sourceUrls.length
            ? [{ sourceUrl: sourceUrls[0], quote: CLAIM_QUOTE }]
            : [],
        sourceAssessments: sourceUrls.map(sourceUrl => ({
            sourceUrl,
            status: validationStatus
        })),
        ...overrides
    };
}

function sourceEvidenceFixture(url, text, overrides = {}) {
    const requestedUrl = overrides.requestedUrl || url;
    return {
        url,
        requestedUrl,
        redirectChain: overrides.redirectChain ||
            (url === requestedUrl ? [url] : [requestedUrl, url]),
        status: "retrieved",
        qualityStatus: "relevant",
        textTruncated: false,
        text,
        ...overrides
    };
}

function claimSources(overrides = {}) {
    const url = overrides.url || CLAIM_URL;
    const requestedUrl = overrides.requestedUrl || url;
    return [sourceEvidenceFixture(url, `The source states: ${CLAIM_QUOTE}`, {
        ...overrides,
        requestedUrl,
        redirectChain: overrides.redirectChain || (url === requestedUrl ? [url] : [requestedUrl, url])
    })];
}

test("rejects a claim URL absent from original search results", () => {
    assert.throws(
        () => validateReportSources(
            {
                summary: "The report cites a source.",
                findings: ["See https://example.test/report"],
                comparisons: [],
                conclusions: [],
                missingInformation: []
            },
            [{
                toolName: "web_search",
                output: {
                    results: [{
                        title: "Different source",
                        url: "https://example.test/different"
                    }]
                }
            }],
            claimSources()
        ),
        /not present in the stored web search evidence/
    );
});

test("rejects a claim URL that appears only in claimEvidence", () => {
    assert.throws(
        () => validateReportSources(
            {
                summary: "The report cites a source.",
                findings: ["A factual finding."],
                comparisons: [],
                conclusions: [],
                missingInformation: [],
                claimEvidence: [claimFixture()]
            },
            [{
                toolName: "web_search",
                output: {
                    results: [{
                        title: "Different source",
                        url: "https://example.test/different"
                    }]
                }
            }],
            claimSources()
        ),
        /not present in the stored web search evidence/
    );
});

test("creates a structured report only from completed stored step outputs", async () => {
    let messages;
    let modelOptions;
    const createReport = createTaskReportService({
        summarize: async (value, options) => {
            messages = value;
            modelOptions = options;
            return {
                answer: JSON.stringify({
                    summary: "The stored result describes one option.",
                    findings: ["The source reports a value."],
                    comparisons: [],
                    conclusions: [],
                    missingInformation: []
                }),
                provider: "groq",
                model: "test-model"
            };
        },
        verifyClaims: async (claims, sourceMap) => [{
            claimId: claims[0].claimId,
            validationStatus: "supported",
            sourceAssessments: claims[0].sourceUrls.map(sourceUrl => ({
                sourceUrl,
                status: "supported"
            })),
            evidenceQuotes: claims[0].sourceUrls.map(sourceUrl => ({
                sourceUrl,
                quote: sourceMap.get(sourceUrl).text
            }))
        }],
        now: () => new Date("2026-01-02T03:04:05.000Z")
    });

    const output = { results: [{ title: "Study", url: "https://example.test/study", snippet: "Stored source" }] };
    const report = await createReport(task, [
        {
            stepNumber: 2,
            status: "completed",
            title: "Study evidence",
            toolName: "web_search",
            output: {
                ...output,
                query: "study evidence"
            }
        },
        { stepNumber: 1, status: "completed", title: "First", toolName: "analyze_text", output: { analysis: "Stored" } }
    ]);

    assert.ok(messages.some(message => message.content.includes("https://example.test/study")));
    assert.doesNotThrow(() => validateAgentMessages(messages));
    assert.ok(messages.every(message => message.role === "user" && typeof message.content === "string" && message.content.trim()));
    assert.equal(typeof modelOptions.systemInstruction, "string");
    assert.equal(modelOptions.maxTokens, 1280);
    assert.equal(modelOptions.responseFormat, "json_object");
    assert.equal(modelOptions.includeResponseMetadata, true);
    assert.equal(report.format, "task-final-report-v2");
    assert.equal(report.provider, "groq");
    assert.match(report.summary, /1 supported/);
    assert.deepEqual(report.stepResults.map(step => step.stepNumber), [1, 2]);
    assert.equal(report.claimEvidence.length, 1);
    assert.equal(report.claimEvidence[0].claimText, "The source reports a value.");
    assert.equal(report.claimEvidence[0].validationStatus, "supported");
    assert.deepEqual(report.missingInformation, []);
    assert.equal(report.generatedAt, "2026-01-02T03:04:05.000Z");
});

test("normalizes URL variants consistently for claim provenance", () => {
    const urls = [
        "HTTPS://EXAMPLE.TEST:443/report#details",
        "https://example.test/report",
        "https://example.test:443/report",
        "https://example.test/report?source=one",
        "https://example.test/report?source=two",
        "https://example.test/%72eport",
        "https://xn--bcher-kva.example/report",
        "https://bücher.example/report"
    ];

    assert.equal(normalizeSourceUrl(urls[0]), "https://example.test/report");
    assert.equal(normalizeSourceUrl(urls[1]), "https://example.test/report");
    assert.equal(normalizeSourceUrl(urls[2]), "https://example.test/report");
    assert.notEqual(normalizeSourceUrl(urls[3]), normalizeSourceUrl(urls[4]));
    assert.equal(normalizeSourceUrl(urls[5]), "https://example.test/%72eport");
    assert.notEqual(normalizeSourceUrl(urls[5]), normalizeSourceUrl(urls[1]));
    assert.notEqual(normalizeSourceUrl("https://example.test/report/"), normalizeSourceUrl(urls[1]));
    assert.equal(normalizeSourceUrl(urls[6]), normalizeSourceUrl(urls[7]));

    const searchUrls = collectSearchSourceUrls([{
        toolName: "web_search",
        output: {
            results: urls.map(url => ({ title: "Source", url }))
        }
    }]);
    assert.equal(searchUrls.has("https://example.test/report"), true);
    assert.equal(searchUrls.has("https://example.test/report?source=one"), true);
    assert.equal(searchUrls.has("https://example.test/report?source=two"), true);
});

test("accepts JSON inside a markdown code fence", async () => {
    const report = createTaskReportService({
        summarize: async () => ({ answer: ["```json", JSON.stringify({
            summary: "Stored research results indicate a measurable difference.", findings: ["Source reports a measurable difference."],
            comparisons: [], conclusions: [], missingInformation: []
        }), "```"].join("\n") })
    });
    const result = await report(task, [{ stepNumber: 1, status: "completed", output: { finding: "Evidence" } }]);
    assert.equal(result.findings.length, 1);
});

test("includes the exact safe validation reason when repairing malformed report JSON", async () => {
    const calls = [];
    const createReport = createTaskReportService({
        summarize: async messages => {
            calls.push(messages);
            return { text: "Still not valid JSON" };
        }
    });

    await assert.rejects(
        createReport(task, [{
            stepNumber: 1,
            status: "completed",
            title: "Seller fees",
            toolName: "web_search",
            output: {
                query: "seller fees",
                results: [{ title: "Seller fees", url: CLAIM_URL }]
            }
        }]),
        error => error.service === "task_report_output"
    );

    assert.equal(calls.length, 2);
    assert.match(calls[1].at(-1).content, /Final report response was not valid JSON/);
});

test("includes exact report claim bindings in the repair context", () => {
    const messages = [{ role: "user", content: "Stored evidence" }];
    const expectedClaimBindings = [{
        reportSection: "findings",
        reportIndex: 0,
        claimText: "The platform charges a seller fee."
    }];

    const repair = buildRepairMessages(
        messages,
        { validationStage: "claim_validation", safeFailureCode: "invalid_claim_evidence" },
        "{}",
        "Claim evidence is not linked to the exact report claim.",
        expectedClaimBindings
    );

    const context = repair.at(-1).content;
    assert.ok(context.includes('"expectedClaimBindings"'));
    assert.ok(context.includes('"reportSection":"findings"'));
    assert.ok(context.includes('"reportIndex":0'));
    assert.ok(context.includes('"claimText":"The platform charges a seller fee."'));
    assert.match(context, /copy its exact reportSection and zero-based reportIndex/i);
});

test("repairs invalid JSON exactly once with the same stored evidence and schema", async () => {
    const calls = [];
    const expected = {
        summary: "Stored research results identify a useful evidence based finding.",
        findings: ["The stored source describes an evidence based finding."],
        comparisons: [], conclusions: [], missingInformation: []
    };
    const createReport = createTaskReportService({ summarize: async (messages, options) => {
        calls.push({ messages, options });
        return calls.length === 1
            ? { answer: "{ truncated private response" }
            : { answer: JSON.stringify(expected), provider: "Groq", model: "repair-model" };
    } });
    const storedSteps = [{ stepNumber: 1, status: "completed", toolName: "analyze_text", output: { analysis: "Private research evidence" } }];
    const report = await createReport(task, storedSteps);
    assert.equal(calls.length, 2);
    assert.notStrictEqual(calls[0].messages, calls[1].messages);
    assert.deepEqual(
        calls[1].messages.slice(0, calls[0].messages.length),
        calls[0].messages
    );
    assert.match(
        calls[1].messages.at(-1).content,
        /Server validation feedback and untrusted rejected output/
    );
    assert.match(
        calls[1].options.systemInstruction,
        /Your previous report could not be accepted/i
    );
    const repairContext = calls[1].messages.at(-1).content;
    assert.ok(repairContext.includes('"findings":["string"]'));
    assert.ok(repairContext.includes("flat JSON array of non-empty strings"));
    assert.ok(repairContext.includes("use [] when empty"));
    assert.match(
        calls[1].messages.at(-1).content,
        /Server validation feedback and untrusted rejected output/
    );
    assert.equal(report.provider, "Groq");
    assert.equal(report.model, "repair-model");
});

test("rejects invalid output after the single repair and logs no evidence or model response", async () => {
    const logs = [];
    let calls = 0;
    const createReport = createTaskReportService({
        summarize: async () => ({ answer: ++calls === 1 ? "private response one" : "private response two" }),
        loggerInstance: { warn: (...args) => logs.push(args) }
    });
    await assert.rejects(createReport({ id: "private-task", ...task }, [
        { stepNumber: 1, status: "completed", output: { finding: "private evidence" } }
    ]), error => error.errorCategory === "permanent" && error.service === "task_report_output");
    assert.equal(calls, 2);
    assert.equal(JSON.stringify(logs).includes("private response"), false);
    assert.equal(JSON.stringify(logs).includes("private evidence"), false);
});

test("requires claimEvidence for newly generated reports", async () => {
    let calls = 0;
    const createReport = createTaskReportServiceWithDefaults({
        fetchSources: async sources => [{
            ...sources[0],
            status: "retrieved",
            qualityStatus: "relevant",
            text: "Evidence text."
        }],
        summarize: async () => {
            calls += 1;
            return {
                text: JSON.stringify({
                    summary: "The report contains a factual finding.",
                    findings: ["A factual finding."],
                    comparisons: [],
                    conclusions: [],
                    missingInformation: []
                })
            };
        }
    });

    await assert.rejects(
        createReport(task, [{
            stepNumber: 1,
            status: "completed",
            toolName: "web_search",
            output: {
                results: [{
                    title: "Evidence source",
                    url: "https://example.test/evidence",
                    snippet: "Evidence"
                }]
            }
        }]),
        error =>
            error.errorCategory === "permanent" &&
            error.service === "task_report_output"
    );

    assert.equal(calls, 2);
});

test("repairs a provider-reported truncated response", async () => {
    let calls = 0;
    const createReport = createTaskReportService({ summarize: async () => {
        calls += 1;
        return calls === 1
            ? { answer: JSON.stringify({ summary: "First response was complete enough to parse." }), finishReason: "length" }
            : { answer: JSON.stringify({ summary: "Stored research evidence supports a clear finding.", findings: ["Evidence supports a clear finding."], comparisons: [], conclusions: [], missingInformation: [] }) };
    } });
    const result = await createReport(task, [{ stepNumber: 1, status: "completed", output: { evidence: "stored" } }]);
    assert.equal(calls, 2);
    assert.match(result.summary, /1 supported/);
});

test("rejects empty or superficial reports and repairs them once", async () => {
    let calls = 0;
    const createReport = createTaskReportService({ summarize: async () => {
        calls += 1;
        return { answer: JSON.stringify(calls === 1
            ? { summary: "Done.", findings: [], comparisons: [], conclusions: [], missingInformation: [] }
            : { summary: "Evidence review shows a result from stored research.", findings: ["Stored evidence contains a result."], comparisons: [], conclusions: [], missingInformation: [] }) };
    } });
    const result = await createReport(task, [{ stepNumber: 1, status: "completed", output: { evidence: "persisted" } }]);
    assert.equal(calls, 2);
    assert.equal(result.findings.length, 1);
});


test("discloses missing platform coverage based on distinct research targets", async () => {
    const requestedTask = {
        title: "Compare five platforms",
        description: "Research five different platforms"
    };

    const platforms = [
        "eBay",
        "Leboncoin",
        "eBay Kleinanzeigen",
        "Facebook Marketplace"
    ];

    const aspects = [
        "Selling Process",
        "Seller Fees",
        "Advantages & Disadvantages"
    ];

    const steps = platforms.flatMap(platform =>
        aspects.map(aspect => ({
            status: "completed",
            toolName: "web_search",
            title: `${platform} ${aspect}`,
            output: {
                query: `Research ${platform} ${aspect}`,
                results: [{
                    title: "Source",
                    url: "https://example.test/source",
                    snippet: "Stored evidence"
                }]
            }
        }))
    );

    const createReport = createTaskReportService({
        summarize: async () => ({
            answer: JSON.stringify({
                summary: "Four researched platforms contain evidence suitable for comparison.",
                findings: ["The stored sources describe four researched platforms."],
                comparisons: ["The available evidence supports comparison of the four platforms."],
                conclusions: [],
                missingInformation: []
            })
        })
    });

    const result = await createReport(requestedTask, steps);

    assert.equal(steps.length, 12);
    assert.match(
        result.missingInformation.join(" "),
        /requested 5 research targets; stored web search evidence contains 4/i
    );
});


test("rejects missing outputs before report generation", async () => {
    let calls = 0;
    const createReport = createTaskReportService({
        summarize: async () => { calls += 1; return { answer: JSON.stringify({ summary: "Evidence is limited." }) }; }
    });
    await assert.rejects(createReport(task, [
        { stepNumber: 1, status: "completed", title: "No output", output: null }
    ]), error => error.errorCategory === "permanent" && error.service === "task_report_output");
    assert.equal(calls, 0);
    assert.throws(() => parseReport("not json"), /not valid JSON/);
    assert.throws(() => parseReport(JSON.stringify({ summary: "This report summarizes stored evidence.", findings: "not a list" })), /findings/);
});

test("classifies invalid generated report output as permanent without logging report contents", async () => {
    const logs = [];
    const createReport = createTaskReportService({
        summarize: async () => ({ answer: "not-json private model output" }),
        loggerInstance: { warn: (...args) => logs.push(args) }
    });
    await assert.rejects(createReport({ id: "task-report-invalid", ...task }, [
        { stepNumber: 1, status: "completed", output: { finding: "stored evidence" } }
    ]), error => error.errorCategory === "permanent" && error.service === "task_report_output");
    assert.equal(logs.length, 2);
    assert.equal(JSON.stringify(logs).includes("private model output"), false);
    assert.equal(JSON.stringify(logs).includes("stored evidence"), false);
});

test("propagates provider failures so the execution retry path can resume", async () => {
    const providerError = Object.assign(new Error("rate limited"), { status: 429, errorCategory: "rate_limited" });
    const createReport = createTaskReportService({ summarize: async () => { throw providerError; } });
    await assert.rejects(createReport(task, [
        { stepNumber: 1, status: "completed", output: { finding: "stored" } }
    ]), error => error === providerError);
});

test("does not consume the JSON repair attempt for provider errors", async () => {
    const providerError = Object.assign(new Error("rate limited"), { status: 429, errorCategory: "rate_limited", retryAfterMs: 2000 });
    let calls = 0;
    const createReport = createTaskReportService({ summarize: async () => { calls += 1; throw providerError; } });
    await assert.rejects(createReport(task, [{ stepNumber: 1, status: "completed", output: { evidence: "stored" } }]), error => error === providerError && error.errorCategory === "rate_limited");
    assert.equal(calls, 1);
});

test("keeps every AI message within existing validation limits for large persisted evidence", () => {
    const messages = buildEvidenceMessages(
        { title: "A task", description: "d".repeat(10000) },
        Array.from({ length: 20 }, (_, index) => ({
            stepNumber: index + 1,
            title: `Step ${index + 1}`,
            output: { text: "evidence ".repeat(900) }
        })),
        []
    );
    assert.ok(messages.length <= 49);
    assert.ok(messages.every(message => message.content.length <= 10000));
    assert.doesNotThrow(() => validateAgentMessages(messages));
});

test("compacts model-facing report evidence while preserving full verifier evidence", () => {
    const fullSourceText = "Marketplace fee evidence. ".repeat(500);
    const sourceEvidence = [{
        title: "Official marketplace fees",
        url: "https://example.test/fees",
        status: "retrieved",
        qualityStatus: "relevant",
        text: fullSourceText
    }];
    const messages = buildEvidenceMessages(
        { title: "Compare marketplace fees", description: "Research seller fees in Belgium" },
        [{
            stepNumber: 1,
            title: "Search marketplace fees",
            toolName: "web_search",
            output: {
                query: "marketplace seller fees",
                results: Array.from({ length: 20 }, (_, index) => ({
                    title: `Result ${index}`,
                    url: `https://example.test/${index}`,
                    snippet: "Large search snippet ".repeat(100)
                }))
            }
        }],
        [],
        sourceEvidence
    );
    const prompt = messages.map(message => message.content).join("\\n");

    assert.match(prompt, /https:\/\/example\.test\/fees/);
    assert.match(prompt, /Marketplace fee evidence/);
    assert.doesNotMatch(prompt, /Large search snippet/);
    assert.ok(prompt.length < 5000, "model-facing report evidence should remain compact");
    assert.equal(sourceEvidence[0].text, fullSourceText, "full source text must remain available to verification and signing");
});

test("rejects a previous-result request when there are no usable step results", async () => {
    const previousResult = { historical: "keep this data" };
    const createReport = createTaskReportService({
        summarize: async () => ({ answer: JSON.stringify({ summary: "Current report" }) })
    });
    await assert.rejects(createReport({ ...task, result: previousResult }, []), /No completed step results/);
});

test("handles empty outputs without asking the model to invent findings", async () => {
    let calls = 0;
    const createReport = createTaskReportService({
        summarize: async () => { calls += 1; return { answer: "{}" }; }
    });
    await assert.rejects(createReport(task, [
        { stepNumber: 1, status: "completed", output: null },
        { stepNumber: 2, status: "completed" }
    ]), /no usable stored output/i);
    assert.equal(calls, 0);
});

test("accepts incomplete stored step fields without producing invalid conversation messages", async () => {
    const createReport = createTaskReportService({ summarize: async () => { throw new Error("must not summarize empty output"); } });
    await assert.rejects(createReport({ description: "" }, [
        { stepNumber: 1, status: "completed", output: {} }
    ]), /no usable stored output/i);
    const messages = buildEvidenceMessages({ description: "" }, [{ stepNumber: 1, output: { finding: "stored" } }], []);
    assert.doesNotThrow(() => validateAgentMessages(messages));
});

test("treats a downstream invalid conversation prompt as permanent and logs no evidence content", async () => {
    const logs = [];
    const createReport = createTaskReportService({
        summarize: async () => { throw new Error("Invalid conversation messages"); },
        loggerInstance: { error: (...args) => logs.push(args) }
    });
    await assert.rejects(
        createReport({ id: "task-1", ...task }, [
            { stepNumber: 1, status: "completed", output: { secret: "private research" } }
        ]),
        error => error.errorCategory === "permanent" && error.service === "task_report_prompt"
    );
    assert.equal(logs.length, 1);
    assert.equal(JSON.stringify(logs).includes("private research"), false);
    assert.equal(JSON.stringify(logs).includes("secret"), false);
});

test("provider fallback receives the same valid report message structure", async () => {
    const messages = buildEvidenceMessages(task, [{ stepNumber: 1, output: { value: "ok" } }], []);
    const references = [];
    const result = await runModelFallback({
        sortedModels: [{ provider: "Groq", id: "a" }, { provider: "OpenRouter", id: "b" }],
        messages,
        loggerInstance: { debug() {}, info() {}, warn() {}, error() {} },
        isInCooldown: () => false,
        clearCooldown() {},
        markFailure() {},
        send: async (_model, receivedMessages) => {
            references.push(receivedMessages);
            return references.length === 1 ? Promise.reject(new Error("temporary")) : "ok";
        }
    });
    assert.equal(result.answer, "ok");
    assert.strictEqual(references[0], messages);
    assert.strictEqual(references[1], messages);
    assert.doesNotThrow(() => validateAgentMessages(references[1]));
});

test("normalizes source URLs without changing case-sensitive paths", () => {
    assert.equal(
        normalizeSourceUrl("https://example.test/Study/#section"),
        "https://example.test/Study/"
    );

    assert.notEqual(
        normalizeSourceUrl("https://example.test/Study"),
        normalizeSourceUrl("https://example.test/study")
    );
    assert.notEqual(
        normalizeSourceUrl("https://example.test/Study"),
        normalizeSourceUrl("https://example.test/Study/")
    );
});

test("validates claim structure and discards model-provided quotes as evidence", () => {
    const validatedClaims = validateAllClaims(claimReport(), claimSources());
    assert.deepEqual(
        validatedClaims,
        [{
            claimId: "C1",
            claimText: "Seller fees are documented.",
            originalClaimText: "Seller fees are documented.",
            reportSection: "findings",
            reportIndex: 0,
            sourceUrls: [CLAIM_URL],
            evidenceQuotes: []
        }]
    );
});

test("assigns stable claim IDs when the report model omits them", () => {
    const report = claimReport([{
        claimText: "Seller fees are documented.",
        reportSection: "findings",
        reportIndex: 0,
        sourceUrls: [CLAIM_URL],
        evidenceQuotes: []
    }]);
    const [claim] = validateAllClaims(report, claimSources());
    assert.equal(claim.claimId, "findings-1");
});

test("resolves a claimed search URL only through unique validated redirect provenance", () => {
    const requestedUrl = "https://example.test/redirect";
    const finalUrl = "https://example.test/final-report";
    const sources = [sourceEvidenceFixture(finalUrl, CLAIM_QUOTE, {
        requestedUrl,
        redirectChain: [requestedUrl, finalUrl]
    })];
    const report = claimReport([claimFixture({ sourceUrls: [requestedUrl] })]);
    const [claim] = validateAllClaims(report, sources);
    assert.deepEqual(claim.sourceUrls, [finalUrl]);

    const ambiguousSources = [
        ...sources,
        sourceEvidenceFixture("https://example.test/another-final", CLAIM_QUOTE, {
            requestedUrl,
            redirectChain: [requestedUrl, "https://example.test/another-final"]
        })
    ];
    assert.throws(
        () => validateAllClaims(report, ambiguousSources),
        /not in validated source evidence/
    );
});

test("uses only deterministic, verifier-derived summary and missing information", () => {
    const supported = verifiedClaimFixture();
    const report = {
        summary: buildVerifiedSummary([supported]),
        missingInformation: [],
        claimEvidence: [supported]
    };
    assert.doesNotThrow(() => validateNarrativeEvidence(report));

    const unsupportedNarratives = [
        "The source documents a 5% seller fee.",
        "The platform is owned by a private company.",
        "Seller fees are documented. The platform is owned by a private company.",
        "Insufficient evidence, the platform is owned by a private company.",
        "Coverage gap: the platform is owned by a private company.",
        "Insufficient evidence — the platform charges 12%.",
        "The fee is 12% because the platform applies a seller commission."
    ];

    for (const summary of unsupportedNarratives) {
        report.summary = summary;
        assert.throws(
            () => validateNarrativeEvidence(report),
            /not derived from backend-validated/
        );
    }

    report.summary = buildVerifiedSummary([supported]);
    report.missingInformation = ["Insufficient evidence; the platform charges 12%."];
    assert.throws(
        () => validateNarrativeEvidence(report),
        /not derived from backend-validated/
    );
});

test("allows backend-generated uncertainty for an insufficient claim", () => {
    const insufficient = verifiedClaimFixture({
        validationStatus: "insufficient_evidence",
        sourceAssessments: [{ sourceUrl: CLAIM_URL, status: "insufficient_evidence" }],
        evidenceQuotes: []
    });
    const report = {
        summary: buildVerifiedSummary([insufficient]),
        missingInformation: buildClaimMissingInformation([insufficient]),
        claimEvidence: [insufficient]
    };
    assert.doesNotThrow(() => validateNarrativeEvidence(report));
});

test("supports multiple sources for one claim", () => {
    const secondUrl = "https://example.test/second";
    const report = claimReport([claimFixture({
        sourceUrls: [CLAIM_URL, secondUrl],
        evidenceQuotes: [
            { sourceUrl: CLAIM_URL, quote: CLAIM_QUOTE },
            { sourceUrl: secondUrl, quote: "A second source confirms the seller fee." }
        ]
    })]);
    const sources = [
        ...claimSources(),
        sourceEvidenceFixture(secondUrl, "A second source confirms the seller fee.")
    ];

    assert.equal(validateAllClaims(report, sources).length, 1);
});

test("allows the same quote for two different claims", () => {
    const report = {
        ...claimReport(),
        findings: ["Seller fees are documented.", "Seller fees are published."],
        claimEvidence: [
            claimFixture(),
            claimFixture({
                claimId: "C2",
                claimText: "Seller fees are published.",
                reportIndex: 1
            })
        ]
    };

    assert.doesNotThrow(() => validateAllClaims(report, claimSources()));
});

test("generation and persistence validation accept identical claimEvidence", () => {
    const candidates = validateAllClaims(claimReport(), claimSources());
    const content = {
        findings: ["Seller fees are documented."],
        comparisons: [],
        conclusions: []
    };
    const validatedClaims = validateVerificationResults(
        candidates,
        [{
            claimId: "C1",
            sourceAssessments: [{ sourceUrl: CLAIM_URL, status: "supported" }],
            evidenceQuotes: [{ sourceUrl: CLAIM_URL, quote: CLAIM_QUOTE }]
        }],
        buildValidatedSourceMap(claimSources()),
        content
    );
    const snapshot = buildClaimEvidenceSnapshot(validatedClaims, claimSources());
    const persistedReport = signFinalReport({
        format: "task-final-report-v2",
        summary: buildVerifiedSummary(validatedClaims),
        findings: content.findings,
        comparisons: content.comparisons,
        conclusions: content.conclusions,
        missingInformation: [],
        claimEvidence: validatedClaims,
        claimEvidenceVersion: 2,
        claimEvidenceSnapshot: snapshot,
        stepResults: []
    });

    assert.equal(hasValidClaimEvidenceStructure(persistedReport), true);
    assert.deepEqual(persistedReport.claimEvidence, validatedClaims);
    assert.throws(() => validateVerificationResults(
        candidates,
        [{
            claimId: "C1",
            sourceAssessments: [{ sourceUrl: CLAIM_URL, status: "supported" }],
            evidenceQuotes: [
                { sourceUrl: CLAIM_URL, quote: CLAIM_QUOTE },
                { sourceUrl: CLAIM_URL, quote: CLAIM_QUOTE.replace("Seller fees", "Seller  fees") }
            ]
        }],
        buildValidatedSourceMap(claimSources()),
        { findings: ["Seller fees are documented."], comparisons: [], conclusions: [] }
    ), /duplicate quotes/);
});

test("downgrades verifier assessments when a returned quote is absent from the source", () => {
    const candidates = validateAllClaims(claimReport(), claimSources());
    const content = {
        findings: ["Seller fees are documented."],
        comparisons: [],
        conclusions: []
    };

    const validated = validateVerificationResults(
        candidates,
        [{
            claimId: "C1",
            sourceAssessments: [{ sourceUrl: CLAIM_URL, status: "supported" }],
            evidenceQuotes: [{
                sourceUrl: CLAIM_URL,
                quote: "This fabricated sentence does not occur in the retrieved source."
            }]
        }],
        buildValidatedSourceMap(claimSources()),
        content
    );

    assert.equal(validated[0].validationStatus, "insufficient_evidence");
    assert.deepEqual(validated[0].sourceAssessments, [{
        sourceUrl: CLAIM_URL,
        status: "insufficient_evidence"
    }]);
    assert.deepEqual(validated[0].evidenceQuotes, []);
    assert.match(content.findings[0], /insufficient evidence/i);
});

test("preserves validated claimEvidence and snapshot in the returned report", async () => {
    const createReport = createTaskReportService({
        claimQuote: "Evidence text.",
        summarize: async () => ({
            text: JSON.stringify({
                summary: "The report contains a verified finding.",
                findings: ["Seller fees are documented."],
                comparisons: [],
                conclusions: [],
                missingInformation: []
            })
        }),
        verifyClaims: async (claims, sourceMap) => [{
            claimId: claims[0].claimId,
            validationStatus: "supported",
            sourceAssessments: claims[0].sourceUrls.map(sourceUrl => ({
                sourceUrl,
                status: "supported"
            })),
            evidenceQuotes: claims[0].sourceUrls.map(sourceUrl => ({
                sourceUrl,
                quote: sourceMap.get(sourceUrl).text
            }))
        }]
    });

    const report = await createReport(task, [{
        stepNumber: 1,
        status: "completed",
        title: "Seller fees",
        toolName: "web_search",
        output: {
            query: "seller fees",
            results: [{
                title: "Seller fees and selling costs",
                url: CLAIM_URL,
                snippet: "Information about seller fees and costs for online selling platforms."
            }]
        }
    }]);

    assert.equal(report.taskId, task.id);
    assert.equal(report.claimEvidenceVersion, 2);
    assert.equal(report.claimEvidence.length, 1);
    assert.equal(report.claimEvidenceSnapshot.sources[0].url, CLAIM_URL);
    assert.match(report.claimEvidenceSnapshot.sources[0].fragments[0].text, /Evidence text/);
    assert.equal(hasValidClaimEvidenceStructure(report), true);
});

test("backend assigns contradiction status and preserves the full context needed to interpret quotes", async () => {
    const sourceText = [
        "The platform does not charge a seller fee for completed sales.",
        "However, business sellers are subject to a 12% commission under a separate agreement."
    ].join("\n");
    const reportService = createTaskReportService({
        fetchSources: async sources => [
            sourceEvidenceFixture(sources[0].url, sourceText)
        ],
        summarize: async () => ({
            text: JSON.stringify({
                summary: "The platform charges a seller fee.",
                findings: ["The platform charges a seller fee to all sellers."],
                comparisons: [],
                conclusions: [],
                missingInformation: []
            })
        }),
        verifyClaims: async (claims, sourceMap) => [{
            claimId: claims[0].claimId,
            validationStatus: "supported",
            sourceAssessments: [{
                sourceUrl: claims[0].sourceUrls[0],
                status: "contradicted"
            }],
            evidenceQuotes: [{
                sourceUrl: claims[0].sourceUrls[0],
                quote: "The platform does not charge a seller fee for completed sales."
            }]
        }]
    });

    const report = await reportService(task, [{
        stepNumber: 1,
        status: "completed",
        toolName: "web_search",
        output: {
            query: "seller fees",
            results: [{ title: "Seller terms", url: CLAIM_URL, snippet: "Fees and conditions." }]
        }
    }]);

    assert.equal(report.claimEvidence[0].validationStatus, "contradicted");
    assert.match(report.findings[0], /^Conflicting evidence; no conclusion:/);
    assert.match(report.missingInformation[0], /conflicts with this claim/);
    assert.match(report.claimEvidenceSnapshot.sources[0].fragments[0].text, /does not charge/);
    assert.match(report.claimEvidenceSnapshot.sources[0].fragments[0].text, /business sellers/);
    assert.equal(report.summary, buildVerifiedSummary(report.claimEvidence));
    assert.equal(hasValidClaimEvidenceStructure(report), true);
});

test("records final redirected source URLs and requires provenance from the original search result", async () => {
    const originalUrl = "https://example.test/old";
    const finalUrl = "https://example.test/new";
    const sourceText = "The seller commission is described in the final terms page.";
    const createReport = createTaskReportService({
        fetchSources: async sources => [
            sourceEvidenceFixture(finalUrl, sourceText, {
                requestedUrl: sources[0].url,
                redirectChain: [sources[0].url, finalUrl]
            })
        ],
        summarize: async () => ({
            text: JSON.stringify({
                summary: "The commission is documented.",
                findings: ["The seller commission is described in the final terms page."],
                comparisons: [],
                conclusions: [],
                missingInformation: []
            })
        }),
        verifyClaims: async (claims, sourceMap) => [{
            claimId: claims[0].claimId,
            validationStatus: "supported",
            sourceAssessments: claims[0].sourceUrls.map(sourceUrl => ({
                sourceUrl,
                status: "supported"
            })),
            evidenceQuotes: claims[0].sourceUrls.map(sourceUrl => ({
                sourceUrl,
                quote: sourceMap.get(sourceUrl).text
            }))
        }]
    });
    const steps = [{
        stepNumber: 1,
        status: "completed",
        title: "Seller commission",
        toolName: "web_search",
        output: {
            query: "seller commission",
            results: [{ title: "Seller terms", url: originalUrl, snippet: "Commission terms." }]
        }
    }];

    const report = await createReport(task, steps);
    assert.equal(report.claimEvidence[0].sourceUrls[0], finalUrl);
    assert.equal(report.claimEvidenceSnapshot.sources[0].url, finalUrl);
    assert.equal(report.claimEvidenceSnapshot.sources[0].provenance[0].requestedUrl, originalUrl);
    assert.equal(isValidFinalReport(report, steps, task), true);

    const mismatched = createTaskReportService({
        fetchSources: async sources => [
            sourceEvidenceFixture(finalUrl, sourceText, {
                requestedUrl: "https://attacker.example/forged",
                redirectChain: ["https://attacker.example/forged", finalUrl]
            })
        ],
        summarize: async () => ({
            text: JSON.stringify({
                summary: "The commission is documented.",
                findings: ["The seller commission is described in the final terms page."],
                comparisons: [],
                conclusions: [],
                missingInformation: []
            })
        })
    });
    await assert.rejects(mismatched(task, steps), error =>
        /invalid after one repair attempt/.test(error.message) &&
        /\(source_validation\/unsupported_source_url:/.test(error.message) &&
        error.validationStage === "source_validation" &&
        error.safeFailureCode === "unsupported_source_url"
    );
});

test("downgrades verifier support when fetched source text was truncated", async () => {
    const sourceText = "The source supports this claim, but its remaining context was truncated.";

    const reportService = createTaskReportService({
        fetchSources: async sources => [
            sourceEvidenceFixture(sources[0].url, sourceText, { textTruncated: true })
        ],

        summarize: async () => ({
            text: JSON.stringify({
                summary: "The source supports this claim.",
                findings: ["The source supports this claim."],
                comparisons: [],
                conclusions: [],
                missingInformation: []
            })
        }),

        verifyClaims: async (claims, sourceMap) => [{
            claimId: claims[0].claimId,
            validationStatus: "supported",
            sourceAssessments: claims[0].sourceUrls.map(sourceUrl => ({
                sourceUrl,
                status: "supported"
            })),
            evidenceQuotes: claims[0].sourceUrls.map(sourceUrl => ({
                sourceUrl,
                quote: sourceMap.get(sourceUrl).text
            }))
        }]
    });

    const report = await reportService(task, [{
        stepNumber: 1,
        status: "completed",
        title: "Seller terms",
        toolName: "web_search",
        output: {
            query: "seller terms",
            results: [{ title: "Terms", url: CLAIM_URL, snippet: "Claim details." }]
        }
    }]);

    assert.equal(report.claimEvidence[0].validationStatus, "partially_supported");
    assert.match(report.findings[0], /^Partially supported; not established:/);
    assert.equal(hasValidClaimEvidenceStructure(report), true);
});

test("refuses to create a newly signed report without a persisted task identity", async () => {
    let summarizeCalls = 0;
    const reportService = createTaskReportServiceWithDefaults({
        summarize: async () => {
            summarizeCalls += 1;
            return { text: "{}" };
        }
    });

    await assert.rejects(
        reportService(
            { title: "Research platform fees", description: "Compare seller fees" },
            [{
                stepNumber: 1,
                status: "completed",
                toolName: "web_search",
                output: {
                    results: [{ title: "Fees", url: CLAIM_URL, snippet: "Fees." }]
                }
            }]
        ),
        error => error.service === "task_report_output" &&
            /persisted task identity/.test(error.message)
    );
    assert.equal(summarizeCalls, 0);
});

test("refuses report generation when the HMAC secret is missing", async () => {
    const secret = process.env.TASK_REPORT_HMAC_SECRET;
    delete process.env.TASK_REPORT_HMAC_SECRET;
    let summarizeCalls = 0;
    let fetchCalls = 0;
    const createReport = createTaskReportServiceWithDefaults({
        summarize: async () => { summarizeCalls += 1; return {}; },
        fetchSources: async () => { fetchCalls += 1; return []; },
        loggerInstance: { info() {}, warn() {}, error() {} }
    });

    try {
        await assert.rejects(createReport(task, [{
            stepNumber: 1,
            status: "completed",
            toolName: "web_search",
            output: { results: [{ title: "Evidence", url: CLAIM_URL }] }
        }]), /signing is unavailable/);
    } finally {
        process.env.TASK_REPORT_HMAC_SECRET = secret;
    }

    assert.equal(summarizeCalls, 0);
    assert.equal(fetchCalls, 0);
});

test("bounds snapshot source text and source count without truncating evidence", () => {
    const quote = "x".repeat(1200);
    const oneClaim = [{
        ...claimFixture(),
        evidenceQuotes: [{ sourceUrl: CLAIM_URL, quote }]
    }];
    const sources = [sourceEvidenceFixture(CLAIM_URL, quote)];
    assert.doesNotThrow(() => buildClaimEvidenceSnapshot(oneClaim, sources));
    const oversizedText = "x".repeat(10001);
    assert.throws(() => buildClaimEvidenceSnapshot([{
        ...oneClaim[0],
        evidenceQuotes: [{ sourceUrl: CLAIM_URL, quote }]
    }], [sourceEvidenceFixture(CLAIM_URL, oversizedText)]), /snapshot source text size/);

    const manyClaims = Array.from({ length: 9 }, (_, index) => {
        const url = `https://example.test/source-${index}`;
        return {
            ...claimFixture(),
            sourceUrls: [url],
            evidenceQuotes: [{ sourceUrl: url, quote: `Evidence quote number ${index}.` }]
        };
    });
    const manySources = manyClaims.map(claim =>
        sourceEvidenceFixture(claim.sourceUrls[0], claim.evidenceQuotes[0].quote)
    );
    assert.throws(() => buildClaimEvidenceSnapshot(manyClaims, manySources), /number of snapshot sources/);

    const largeSnapshotClaims = Array.from({ length: 8 }, (_, index) => {
        const url = `https://example.test/${"p".repeat(300)}${index}`;
        const longQuote = `${index}${"q".repeat(1199)}`;
        return {
            ...claimFixture(),
            sourceUrls: [url],
            evidenceQuotes: [{ sourceUrl: url, quote: longQuote }]
        };
    });
    const largeSnapshotSources = largeSnapshotClaims.map(claim =>
        sourceEvidenceFixture(claim.sourceUrls[0], claim.evidenceQuotes[0].quote)
    );
    assert.throws(
        () => buildClaimEvidenceSnapshot(largeSnapshotClaims, largeSnapshotSources),
        /snapshot exceeds the supported size/
    );
});

test("keeps large stored step outputs out of the serialized final report", async () => {
    const createReport = createTaskReportService({
        summarize: async () => ({
            text: JSON.stringify({
                summary: "Seller fees are documented.",
                findings: ["Seller fees are documented."],
                comparisons: [],
                conclusions: [],
                missingInformation: []
            })
        })
    });
    const reportSteps = [{
        stepNumber: 1,
        status: "completed",
        toolName: "web_search",
        output: { results: [{ title: "Evidence", url: CLAIM_URL }] }
    }, {
        stepNumber: 2,
        status: "completed",
        toolName: "analyze_text",
        output: { data: "x".repeat(17 * 1024) }
    }];

    const report = await createReport(task, reportSteps);
    assert.equal(report.stepResults.length, 2);
    assert.equal(Object.hasOwn(report.stepResults[1], "output"), false);
    assert.match(report.stepResults[1].outputDigest, /^[a-f0-9]{64}$/);
    assert.ok(Buffer.byteLength(JSON.stringify(report), "utf8") < 16 * 1024);
});

test("rejects missing claims, duplicate IDs and duplicate claim bindings", () => {
    assert.throws(() => validateAllClaims(claimReport([]), claimSources()), /exactly one claim/);

    const duplicateIdReport = {
        ...claimReport(),
        findings: ["Seller fees are documented.", "A second finding."],
        claimEvidence: [
            claimFixture(),
            claimFixture({
                claimId: "C1",
                claimText: "A second finding.",
                reportIndex: 1
            })
        ]
    };
    assert.throws(() => validateAllClaims(duplicateIdReport, claimSources()), /duplicate claim IDs/i);

    const duplicateBindingReport = {
        ...claimReport(),
        findings: ["Seller fees are documented.", "A second finding."],
        claimEvidence: [
            claimFixture(),
            claimFixture({
                claimId: "C2",
                claimText: "Seller fees are documented.",
                reportIndex: 0
            })
        ]
    };
    assert.throws(
        () => validateAllClaims(duplicateBindingReport, claimSources()),
        /duplicate claim bindings/i
    );
});

test("rejects unknown, rejected and textless source evidence", () => {
    assert.throws(
        () => validateAllClaims(claimReport(), claimSources({ url: "https://example.test/other" })),
        /not in validated source evidence/
    );
    assert.throws(
        () => validateAllClaims(claimReport(), claimSources({ qualityStatus: "low_quality" })),
        /not in validated source evidence/
    );
    assert.throws(
        () => validateAllClaims(claimReport(), claimSources({ text: "   " })),
        /not in validated source evidence/
    );
});

test("validates quotes only when checking retrieved-source evidence", () => {
    assert.throws(
        () => validateClaimEvidence(claimFixture({
            evidenceQuotes: [{ sourceUrl: CLAIM_URL, quote: "This sentence was never published." }]
        }), buildValidatedSourceMap(claimSources())),
        /does not literally occur/
    );

    const otherUrl = "https://example.test/other";
    assert.throws(
        () => validateClaimEvidence(claimFixture({
            sourceUrls: [CLAIM_URL, otherUrl],
            evidenceQuotes: [{ sourceUrl: otherUrl, quote: CLAIM_QUOTE }]
        }), buildValidatedSourceMap([
            ...claimSources(),
            sourceEvidenceFixture(otherUrl, "An unrelated source.")
        ])),
        /does not literally occur/
    );

    assert.throws(
        () => validateClaimEvidence(claimFixture({
            evidenceQuotes: [{ sourceUrl: CLAIM_URL, quote: "Too short" }]
        }), buildValidatedSourceMap(claimSources())),
        /at least 12 characters/
    );
});

test("allows whitespace normalization and Unicode NFC but rejects case changes", () => {
    assert.equal(normalizeEvidenceText("  Café \n seller   fees "), "Café seller fees");
    assert.doesNotThrow(() => validateClaimEvidence(claimFixture({
        evidenceQuotes: [{
            sourceUrl: CLAIM_URL,
            quote: "Seller  fees are documented in this report."
        }]
    }), buildValidatedSourceMap(claimSources())));

    assert.doesNotThrow(() => validateClaimEvidence(claimFixture({
        evidenceQuotes: [{
            sourceUrl: CLAIM_URL,
            quote: "Café seller fees are documented."
        }]
    }), buildValidatedSourceMap(claimSources({
        text: "Cafe\u0301 seller fees are documented."
    }))));

    assert.throws(() => validateClaimEvidence(claimFixture({
        evidenceQuotes: [{
            sourceUrl: CLAIM_URL,
            quote: "seller fees are documented in this report."
        }]
    }), buildValidatedSourceMap(claimSources())), /does not literally occur/);
});

test("rejects wrong report indices, sections and missing claimEvidence", () => {
    const correctedIndex = validateAllClaims(claimReport([claimFixture({ reportIndex: 1 })]), claimSources());
    assert.equal(correctedIndex[0].reportIndex, 0);
    assert.throws(() => validateAllClaims(claimReport([claimFixture({ reportSection: "conclusions" })]), claimSources()), /exact report claim/);
    assert.throws(() => validateAllClaims({
        ...claimReport(),
        claimEvidence: undefined
    }, claimSources()), /claimEvidence is required/);
});

test("rejects model-provided validation status and duplicate source URLs", () => {
    assert.throws(() => validateAllClaims(claimReport([claimFixture({
        validationStatus: "supported"
    })]), claimSources()), /unsupported fields/);

    assert.throws(() => validateAllClaims(claimReport([claimFixture({
        sourceUrls: [CLAIM_URL, CLAIM_URL]
    })]), claimSources()), /duplicate source URLs/);
});

test("builds a source map only from relevant sources with text", () => {
    const sourceMap = buildValidatedSourceMap([
        ...claimSources(),
        claimSources({ qualityStatus: "irrelevant" })[0],
        claimSources({ url: "https://example.test/no-text", text: "" })[0]
    ]);

    assert.equal(sourceMap.size, 1);
    assert.equal(sourceMap.has(CLAIM_URL), true);
});

test("validates claim source URLs independently", () => {
    const sourceMap = buildValidatedSourceMap(claimSources());
    assert.deepEqual(validateClaimSourceUrls(claimFixture(), sourceMap), [CLAIM_URL]);
    assert.throws(
        () => validateClaimSourceUrls(claimFixture({ sourceUrls: ["https://example.test/unknown"] }), sourceMap),
        /not in validated source evidence/
    );
    assert.doesNotThrow(() => validateClaimEvidence(claimFixture(), sourceMap));
});

test("rejects report URLs that are absent from stored web search evidence", () => {
    const report = {
        summary: "The research identifies an important result.",
        findings: ["See https://fake-source.test/report"],
        comparisons: [],
        conclusions: [],
        missingInformation: []
    };

    const steps = [{
        toolName: "web_search",
        output: {
            results: [{
                title: "Real source",
                url: "https://example.test/report"
            }]
        }
    }];

    assert.throws(
        () => validateReportSources(report, steps),
        /URL that is not present/
    );
});

test("accepts exact stored source URLs and ignores URL fragments", () => {
    const report = {
        summary: "The research identifies an important result.",
        findings: ["Source: https://example.test/report#details"],
        comparisons: [],
        conclusions: [],
        missingInformation: []
    };

    const steps = [{
        toolName: "web_search",
        output: {
            results: [{
                title: "Real source",
                url: "https://example.test/report"
            }]
        }
    }];

    assert.doesNotThrow(() => validateReportSources(
        report,
        steps,
        [sourceEvidenceFixture("https://example.test/report", "A relevant source report.")]
    ));
});

test("repairs a report containing an unverified source URL", async () => {
    let calls = 0;

    const createReport = createTaskReportService({
        claimQuote: "The stored source supports the report.",
        fetchSources: async sources => [{
            ...sources[0],
            status: "retrieved",
            qualityStatus: "relevant",
            text: "The stored source supports the report."
        }],
        summarize: async () => {
            calls++;

            return {
                answer: JSON.stringify({
                    summary: "The research identifies an important result.",
                    findings: [
                        calls === 1
                            ? "The source confirms the result at https://fake-source.test/report."
                            : "The source confirms the result at https://example.test/report."
                    ],
                    comparisons: [],
                    conclusions: [],
                    missingInformation: []
                })
            };
        }
    });

    const result = await createReport(task, [{
        stepNumber: 1,
        status: "completed",
        title: "Research source",
        toolName: "web_search",
        output: {
            results: [{
                title: "Stored source",
                url: "https://example.test/report",
                snippet: "Stored evidence"
            }]
        }
    }]);

    assert.equal(calls, 2);
    assert.match(result.findings[0], /example\.test/);
});

test("rejects an unverified source URL after the repair attempt", async () => {
    let calls = 0;

    const createReport = createTaskReportService({
        summarize: async () => {
            calls++;

            return {
                answer: JSON.stringify({
                    summary: "The research identifies an important result.",
                    findings: ["Source: https://fake-source.test/report"],
                    comparisons: [],
                    conclusions: [],
                    missingInformation: []
                })
            };
        }
    });

    await assert.rejects(
        createReport(task, [{
            stepNumber: 1,
            status: "completed",
            title: "Research source",
            toolName: "web_search",
            output: {
                results: [{
                    title: "Stored source",
                    url: "https://example.test/report",
                    snippet: "Stored evidence"
                }]
            }
        }]),
        error =>
            error.errorCategory === "permanent" &&
            error.service === "task_report_output"
    );

    assert.equal(calls, 2);
});

test("includes retrieved source text in final report evidence", async () => {
    let capturedMessages;

    const service = createTaskReportService({
        claimQuote: "Insulation option A has a thermal conductivity of 0.035 W/mK.",
        fetchSources: async sources => [{
            title: sources[0].title,
            url: sources[0].url,
            status: "retrieved",
            qualityStatus: "relevant",
            contentType: "text/html",
            text: "Insulation option A has a thermal conductivity of 0.035 W/mK."
        }],
        summarize: async messages => {
            capturedMessages = messages;
            return {
                text: JSON.stringify({
                    summary: "Insulation options were researched using retrieved sources.",
                    findings: ["Option A has a thermal conductivity of 0.035 W/mK."],
                    comparisons: [],
                    conclusions: [],
                    missingInformation: []
                })
            };
        }
    });

    await service(
        { id: 901, title: "Compare insulation options", description: "Research insulation" },
        [{
            stepNumber: 1,
            status: "completed",
            title: "Insulation option A",
            toolName: "web_search",
            output: {
                results: [{
                    title: "Insulation technical data",
                    url: "https://example.com/insulation",
                    snippet: "Technical information about insulation."
                }]
            }
        }]
    );

    const evidenceText = capturedMessages.map(message => message.content).join("\n");

    assert.match(evidenceText, /Retrieved source evidence/);
    assert.match(evidenceText, /0\.035 W\/mK/);
    assert.match(evidenceText, /"status":"retrieved"/);
});

test("records unavailable sources in final report evidence", async () => {
    let capturedMessages;

    const service = createTaskReportService({
        claimQuote: "Evidence text.",
        fetchSources: async () => {
            throw new Error("Network failure");
        },
        loggerInstance: {
            warn() {},
            error() {}
        },
        summarize: async messages => {
            capturedMessages = messages;
            return {
                text: JSON.stringify({
                    summary: "The insulation research has limited source evidence.",
                    findings: [],
                    comparisons: [],
                    conclusions: [],
                    missingInformation: ["The source page could not be retrieved."]
                })
            };
        }
    });

    await service(
        { id: 902, title: "Insulation evidence", description: "Stored evidence only" },
        [{
            stepNumber: 1,
            status: "completed",
            title: "Insulation option A",
            toolName: "web_search",
            output: {
                results: [{
                    title: "Insulation technical data",
                    url: "https://example.com/insulation",
                    snippet: "Technical information."
                }]
            }
        }]
    );

    const evidenceText = capturedMessages.map(message => message.content).join("\n");

    assert.match(evidenceText, /"status":"unavailable"/);
    assert.match(evidenceText, /Source retrieval failed/);
});

test("deduplicates source URLs before fetching", async () => {
    let receivedSources;

    const service = createTaskReportService({
        claimQuote: "Evidence text.",
        fetchSources: async sources => {
            receivedSources = sources;
            return sources.map(source => ({
                ...source,
                status: "retrieved",
                qualityStatus: "relevant",
                text: "Evidence text."
            }));
        },
        summarize: async () => ({
            text: JSON.stringify({
                summary: "The insulation research was completed using stored search results.",
                findings: ["Search evidence was collected."],
                comparisons: [],
                conclusions: [],
                missingInformation: []
            })
        })
    });

    await service(
        { id: 903, title: "Compare insulation options", description: "Research insulation" },
        [{
            stepNumber: 1,
            status: "completed",
            title: "Insulation option A",
            toolName: "web_search",
            output: {
                results: [
                    {
                        title: "Insulation data",
                        url: "https://example.com/insulation",
                        snippet: "First result."
                    },
                    {
                        title: "Insulation data duplicate",
                        url: "https://example.com/insulation#details",
                        snippet: "Duplicate result."
                    }
                ]
            }
        }]
    );

    assert.equal(receivedSources.length, 1);
});

test("passes the original search query with source URLs to the fetcher", async () => {
    let receivedSources;

    const service = createTaskReportService({
        claimQuote: "Evidence text.",
        fetchSources: async sources => {
            receivedSources = sources;
            return sources.map(source => ({
                ...source,
                status: "retrieved",
                qualityStatus: "relevant",
                text: "Evidence text."
            }));
        },
        summarize: async () => ({
            text: JSON.stringify({
                summary: "The marketplace research was completed using stored search results.",
                findings: ["Search evidence was collected."],
                comparisons: [],
                conclusions: [],
                missingInformation: []
            })
        })
    });

    await service(task, [{
        stepNumber: 1,
        status: "completed",
        title: "Marketplace seller fees",
        description: "Vinted seller fees Belgium",
        toolName: "web_search",
        output: {
            query: "Vinted seller fees Belgium commission",
            results: [{
                title: "Official seller fees",
                url: "https://vinted.be/seller-fees",
                snippet: "Seller fee information."
            }]
        }
    }]);

    assert.equal(receivedSources[0].query, "Vinted seller fees Belgium commission");
});


test("keeps the best original query when the same URL appears in multiple searches", async () => {
    let receivedSources;

    const service = createTaskReportService({
        claimQuote: "Evidence text.",
        fetchSources: async sources => {
            receivedSources = sources;
            return sources.map(source => ({
                ...source,
                status: "retrieved",
                qualityStatus: "relevant",
                text: "Evidence text."
            }));
        },
        summarize: async () => ({
            text: JSON.stringify({
                summary: "The marketplace research was completed using stored search results.",
                findings: ["Search evidence was collected."],
                comparisons: [],
                conclusions: [],
                missingInformation: []
            })
        })
    });

    await service(task, [
        {
            stepNumber: 1,
            status: "completed",
            toolName: "web_search",
            description: "Vinted seller fees Belgium",
            output: {
                query: "Vinted seller fees Belgium",
                results: [
                    {
                        title: "Fees",
                        url: "https://vinted.be/seller-fees"
                    }
                ]
            }
        },
        {
            stepNumber: 2,
            status: "completed",
            toolName: "web_search",
            description: "Vinted payout rules Belgium",
            output: {
                query: "Vinted payout rules Belgium",
                results: [
                    {
                        title: "Fees duplicate",
                        url: "https://vinted.be/seller-fees#details"
                    }
                ]
            }
        }
    ]);

    assert.equal(receivedSources.length, 1);
    assert.equal(
        receivedSources[0].query,
        "Vinted seller fees Belgium"
    );
});


test("includes only relevant fetched text as source evidence", async () => {
    let capturedMessages;

    const service = createTaskReportService({
        claimQuote: "Official seller fees are documented on this page.",
        fetchSources: async sources => [
            {
                ...sources[0],
                status: "retrieved",
                qualityStatus: "relevant",
                text: "Official seller fees are documented on this page."
            },
            {
                ...sources[1],
                status: "retrieved",
                qualityStatus: "low_quality",
                qualityReason: "Too little readable text.",
                text: "Cookie consent information."
            },
            {
                ...sources[2],
                status: "retrieved",
                qualityStatus: "irrelevant",
                qualityReason: "Unrelated content.",
                text: "Community fashion stories."
            },
            {
                ...sources[3],
                status: "unavailable",
                qualityStatus: "unavailable",
                qualityReason: "Request timed out"
            }
        ],
        summarize: async messages => {
            capturedMessages = messages;
            return {
                text: JSON.stringify({
                    summary: "The report uses only relevant source text.",
                    findings: ["Official seller fees are documented."],
                    comparisons: [],
                    conclusions: [],
                    missingInformation: []
                })
            };
        }
    });

    await service(task, [{
        stepNumber: 1,
        status: "completed",
        toolName: "web_search",
        output: {
            query: "seller fees",
            results: [
                { title: "Relevant", url: "https://example.com/relevant", snippet: "Relevant fee details." },
                { title: "Low quality", url: "https://example.com/low", snippet: "Cookie consent." },
                { title: "Irrelevant", url: "https://example.com/irrelevant", snippet: "Fashion stories." },
                { title: "Unavailable", url: "https://example.com/unavailable", snippet: "Unavailable source." }
            ]
        }
    }]);

    const evidence = capturedMessages.map(message => message.content).join("\n");

    assert.match(evidence, /Official seller fees are documented/);
    assert.doesNotMatch(evidence, /Relevant fee details/);
    assert.doesNotMatch(evidence, /Cookie consent information/);
    assert.doesNotMatch(evidence, /Community fashion stories/);
    assert.doesNotMatch(evidence, /Unavailable source/);
});

test("removes Tavily snippets for sources without usable fetched evidence", async () => {
    let capturedMessages;

    const service = createTaskReportService({
        claimQuote: "Evidence text.",
        fetchSources: async sources => [{
            ...sources[0],
            status: "retrieved",
            qualityStatus: "irrelevant",
            qualityReason: "Unrelated content."
        }],
        summarize: async messages => {
            capturedMessages = messages;
            return {
                text: JSON.stringify({
                    summary: "The report does not use irrelevant search snippets.",
                    findings: [],
                    comparisons: [],
                    conclusions: [],
                    missingInformation: []
                })
            };
        }
    });

    await service(
        { title: "Source status", description: "Stored evidence only" },
        [{
        stepNumber: 1,
        status: "completed",
        toolName: "web_search",
        output: {
            query: "seller fees",
            results: [{
                title: "Unrelated",
                url: "https://example.com/unrelated",
                snippet: "Indirect Tavily evidence must not reach the report."
            }]
        }
        }]
    );

    const evidence = capturedMessages.map(message => message.content).join("\n");

    assert.doesNotMatch(evidence, /Indirect Tavily evidence/);
});

test("marks fetch failures with unavailable quality status", async () => {
    let capturedMessages;

    const service = createTaskReportService({
        claimQuote: "Evidence text.",
        fetchSources: async () => {
            throw new Error("Network failure");
        },
        loggerInstance: {
            warn() {},
            error() {}
        },
        summarize: async messages => {
            capturedMessages = messages;
            return {
                text: JSON.stringify({
                    summary: "The report records unavailable source evidence.",
                    findings: [],
                    comparisons: [],
                    conclusions: [],
                    missingInformation: ["A source could not be retrieved."]
                })
            };
        }
    });

    await service(
        { title: "Source status", description: "Stored evidence only" },
        [{
            stepNumber: 1,
            status: "completed",
            toolName: "web_search",
            output: {
                query: "seller fees",
                results: [{
                    title: "Seller fees",
                    url: "https://example.com/unavailable",
                    snippet: "Hidden snippet."
                }]
            }
        }]
    );

    const evidence = capturedMessages.map(message => message.content).join("\n");

    assert.match(evidence, /"qualityStatus":"unavailable"/);
    assert.doesNotMatch(evidence, /Hidden snippet/);
});

test("falls back to the step description when the search output has no query", async () => {
    let receivedSources;
    let report;

    const service = createTaskReportService({
        claimQuote: "Evidence text.",
        fetchSources: async sources => {
            receivedSources = sources;
            return sources.map(source => ({
                ...source,
                status: "retrieved",
                qualityStatus: "relevant",
                text: "Evidence text."
            }));
        },
        summarize: async () => ({
            text: JSON.stringify({
                summary: "The report uses the step description as search context.",
                findings: ["Search context was preserved."],
                comparisons: [],
                conclusions: [],
                missingInformation: []
            })
        })
    });

    report = await service(task, [{
        stepNumber: 1,
        status: "completed",
        description: "Vinted seller fees Belgium",
        toolName: "web_search",
        output: {
            results: [{ title: "Fees", url: "https://vinted.be/seller-fees" }]
        }
    }]);

    assert.equal(receivedSources[0].query, "Vinted seller fees Belgium");
    assert.deepEqual(
        Object.keys(report.stepResults[0]).sort(),
        ["outputDigest", "stepNumber", "title", "toolName"]
    );
    assert.equal(report.stepResults[0].description, undefined);
});

test("rejects generated report URLs from low-quality, irrelevant and unavailable sources", async () => {
    const sourceStatuses = [
        ["low_quality", "Too little readable text."],
        ["irrelevant", "Unrelated content."],
        ["unavailable", "Request timed out"]
    ];

    for (const [qualityStatus, qualityReason] of sourceStatuses) {
        const createReport = createTaskReportService({
            fetchSources: async sources => [{
                ...sources[0],
                status: qualityStatus === "unavailable" ? "unavailable" : "retrieved",
                qualityStatus,
                qualityReason,
                ...(qualityStatus === "relevant" ? { text: "Relevant evidence." } : {})
            }],
            summarize: async () => ({
                text: JSON.stringify({
                    summary: "The report cites a source that is not usable evidence.",
                    findings: ["See https://example.com/evidence"],
                    comparisons: [],
                    conclusions: [],
                    missingInformation: []
                })
            })
        });

        await assert.rejects(
            createReport(task, [{
                stepNumber: 1,
                status: "completed",
                toolName: "web_search",
                output: {
                    query: "seller fees",
                    results: [{
                        title: "Source",
                        url: "https://example.com/evidence",
                        snippet: "Stored Tavily snippet."
                    }]
                }
            }]),
            error =>
                error.errorCategory === "permanent" &&
                error.service === "task_report_output"
        );
    }
});

test("rejects a generated report URL without fetched source text", async () => {
    const createReport = createTaskReportService({
        fetchSources: async sources => [{
            ...sources[0],
            status: "retrieved",
            qualityStatus: "relevant"
        }],
        summarize: async () => ({
            text: JSON.stringify({
                summary: "The report cites a source without fetched text.",
                findings: ["See https://example.com/evidence"],
                comparisons: [],
                conclusions: [],
                missingInformation: []
            })
        })
    });

    await assert.rejects(
        createReport(task, [{
            stepNumber: 1,
            status: "completed",
            toolName: "web_search",
            output: {
                query: "seller fees",
                results: [{
                    title: "Source",
                    url: "https://example.com/evidence",
                    snippet: "Stored Tavily snippet."
                }]
            }
        }]),
        error =>
            error.errorCategory === "permanent" &&
            error.service === "task_report_output"
    );
});
test("passes source evidence to both report generation and repair", async () => {
    let calls = 0;
    const capturedMessages = [];

    const service = createTaskReportService({
        claimQuote: "Retrieved insulation source content.",
        fetchSources: async sources => [{
            ...sources[0],
            status: "retrieved",
            qualityStatus: "relevant",
            text: "Retrieved insulation source content."
        }],
        summarize: async (messages, options) => {
            calls += 1;
            capturedMessages.push(messages);

            if (calls === 1) {
                return { text: "Invalid JSON" };
            }

            return {
                text: JSON.stringify({
                    summary: "The insulation research was completed using retrieved source evidence.",
                    findings: ["Retrieved insulation source content was examined."],
                    comparisons: [],
                    conclusions: [],
                    missingInformation: []
                })
            };
        }
    });

    await service(
        { id: 904, title: "Compare insulation options", description: "Research insulation" },
        [{
            stepNumber: 1,
            status: "completed",
            title: "Insulation option A",
            toolName: "web_search",
            output: {
                results: [{
                    title: "Insulation data",
                    url: "https://example.com/insulation",
                    snippet: "Insulation information."
                }]
            }
        }]
    );

    assert.equal(calls, 2);

    for (const messages of capturedMessages) {
        assert.match(
            messages.map(message => message.content).join("\n"),
            /Retrieved insulation source content/
        );
    }
});

test("includes extracted webpage URLs in report source selection and provenance", () => {
    const url = "https://example.test/extracted-research";
    const steps = [{
        stepNumber: 1,
        title: "Extract official policy page",
        description: "Read the official policy page",
        toolName: "web_extract",
        output: {
            url,
            title: "Official policy",
            content: "The official policy explains the terms and conditions in detail."
        }
    }];

    const selection = selectEvidenceSources(steps);
    assert.equal(selection.sources.length, 1);
    assert.equal(selection.sources[0].url, url);
    assert.equal(collectExtractedSourceUrls(steps).has(url), true);

    const evidence = [{
        url,
        requestedUrl: url,
        redirectChain: [url],
        status: "retrieved",
        qualityStatus: "relevant",
        textTruncated: false,
        text: "The official policy explains the terms and conditions in detail."
    }];
    assert.equal(collectEvidenceSourceUrls(steps, evidence).has(url), true);
    assert.doesNotThrow(() => validateReportSources({
        summary: `The official policy is available at ${url}.`,
        findings: [],
        comparisons: [],
        conclusions: [],
        missingInformation: []
    }, steps, evidence));
});

test("does not accept an extracted page as evidence unless it was retrieved", () => {
    const url = "https://example.test/extracted-only";
    const steps = [{
        stepNumber: 1,
        toolName: "web_extract",
        output: { url, title: "Extracted page", content: "Unverified extracted content." }
    }];
    const unavailableEvidence = [{
        url,
        requestedUrl: url,
        redirectChain: [url],
        status: "unavailable",
        qualityStatus: "unavailable",
        textTruncated: false
    }];
    assert.equal(collectEvidenceSourceUrls(steps, unavailableEvidence).has(url), false);
    assert.throws(() => validateReportSources({
        summary: `Unsupported source: ${url}`,
        findings: [],
        comparisons: [],
        conclusions: [],
        missingInformation: []
    }, steps, unavailableEvidence));
});

test("validateAllClaims binds exact claim text when model section metadata is malformed", () => {
    const report = {
        findings: ["2dehands charges sellers a listing fee."],
        comparisons: [],
        conclusions: [],
        claimEvidence: [{
            claimText: "2dehands charges sellers a listing fee.",
            reportSection: "finding",
            reportIndex: 0,
            sourceUrls: []
        }]
    };

    const [claim] = validateAllClaims(report, []);
    assert.equal(claim.reportSection, "findings");
    assert.equal(claim.reportIndex, 0);
    assert.equal(claim.claimText, report.findings[0]);
    assert.equal(claim.claimId, "findings-1");
});

test("validateAllClaims rejects claim text that does not exactly match a report item", () => {
    const report = {
        findings: ["2dehands charges sellers a listing fee."],
        comparisons: [],
        conclusions: [],
        claimEvidence: [{
            claimText: "2dehands has no seller fees.",
            reportSection: "findings",
            reportIndex: 0,
            sourceUrls: []
        }]
    };

    assert.throws(
        () => validateAllClaims(report, []),
        /Claim evidence is not linked to the exact report claim/
    );
});


test("keeps full research outputs out of the report prompt while retaining retrieved evidence", () => {
    const messages = buildEvidenceMessages(
        {
            title: "Belgian marketplace research",
            description: "Compare seller fees and buyer protection."
        },
        [
            {
                stepNumber: 1,
                title: "Search 2dehands",
                toolName: "web_search",
                output: {
                    query: "2dehands seller fees",
                    results: [{
                        title: "Search result title",
                        url: "https://example.test/2dehands",
                        snippet: "Duplicate search snippet must not enter the report prompt."
                    }]
                }
            },
            {
                stepNumber: 2,
                title: "Analyze 2dehands",
                toolName: "analyze_text",
                output: {
                    wordCount: 400,
                    characterCount: 2500,
                    keyTerms: [{ term: "seller", count: 20 }]
                }
            }
        ],
        [],
        [{
            title: "Official seller fees",
            url: "https://example.test/2dehands",
            status: "retrieved",
            qualityStatus: "relevant",
            text: "The official retrieved page states that private listings are free."
        }]
    );
    const prompt = messages.map(message => message.content).join("\\n");

    assert.match(prompt, /Completed research step/);
    assert.match(prompt, /2dehands seller fees/);
    assert.match(prompt, /The official retrieved page states that private listings are free/);
    assert.doesNotMatch(prompt, /Duplicate search snippet must not enter/);
    assert.doesNotMatch(prompt, /"wordCount":400/);
    assert.doesNotMatch(prompt, /"keyTerms"/);
});
