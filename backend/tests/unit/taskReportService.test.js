const test = require("node:test");
const assert = require("node:assert/strict");
const validateAgentMessages = require("../../src/services/validateAgentMessages");
const { runModelFallback } = require("../../src/services/aiAgent");
const {
    createTaskReportService: createTaskReportServiceWithDefaults,
    parseReport,
    buildEvidenceMessages,
    validateReportSources,
    normalizeSourceUrl
} = require("../../src/services/taskReportService");

const createTaskReportService = options =>
    createTaskReportServiceWithDefaults({
        fetchSources: async () => [],
        ...options
    });

const task = { title: "Compare insulation options", description: "Research stored results only" };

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
        now: () => new Date("2026-01-02T03:04:05.000Z")
    });
    const output = { results: [{ title: "Study", url: "https://example.test/study", snippet: "Stored source" }] };
    const report = await createReport(task, [
        { stepNumber: 2, status: "completed", title: "Second", toolName: "web_search", output },
        { stepNumber: 1, status: "completed", title: "First", toolName: "analyze_text", output: { analysis: "Stored" } }
    ]);

    assert.ok(messages.some(message => message.content.includes("https://example.test/study")));
    assert.doesNotThrow(() => validateAgentMessages(messages));
    assert.ok(messages.every(message => message.role === "user" && typeof message.content === "string" && message.content.trim()));
    assert.equal(typeof modelOptions.systemInstruction, "string");
    assert.equal(modelOptions.maxTokens, 4096);
    assert.equal(modelOptions.includeResponseMetadata, true);
    assert.equal(report.format, "task-final-report-v1");
    assert.equal(report.provider, "groq");
    assert.equal(report.summary, "The stored result describes one option.");
    assert.deepEqual(report.stepResults.map(step => step.stepNumber), [1, 2]);
    assert.deepEqual(report.missingInformation, []);
    assert.equal(report.generatedAt, "2026-01-02T03:04:05.000Z");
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
    assert.strictEqual(calls[0].messages, calls[1].messages);
    assert.match(calls[1].options.systemInstruction, /previous response could not be accepted/i);
    assert.equal(report.provider, "Groq");
    assert.equal(report.model, "repair-model");
});

test("rejects invalid output after the single repair and logs no evidence or model response", async () => {
    const logs = [];
    let calls = 0;
    const createReport = createTaskReportService({
        summarize: async () => ({ answer: ++calls === 1 ? "private response one" : "private response two" }),
        loggerInstance: { error: (...args) => logs.push(args) }
    });
    await assert.rejects(createReport({ id: "private-task", ...task }, [
        { stepNumber: 1, status: "completed", output: { finding: "private evidence" } }
    ]), error => error.errorCategory === "permanent" && error.service === "task_report_output");
    assert.equal(calls, 2);
    assert.equal(JSON.stringify(logs).includes("private response"), false);
    assert.equal(JSON.stringify(logs).includes("private evidence"), false);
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
    assert.match(result.summary, /Stored research/);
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
                results: [{ title: "Source", snippet: "Stored evidence" }]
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
        /requested 5 distinct research targets.*only 4 distinct targets/i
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
        loggerInstance: { error: (...args) => logs.push(args) }
    });
    await assert.rejects(createReport({ id: "task-report-invalid", ...task }, [
        { stepNumber: 1, status: "completed", output: { finding: "stored evidence" } }
    ]), error => error.errorCategory === "permanent" && error.service === "task_report_output");
    assert.equal(logs.length, 1);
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
        "https://example.test/Study"
    );

    assert.notEqual(
        normalizeSourceUrl("https://example.test/Study"),
        normalizeSourceUrl("https://example.test/study")
    );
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

    assert.doesNotThrow(() => validateReportSources(report, steps));
});

test("repairs a report containing an unverified source URL", async () => {
    let calls = 0;

    const createReport = createTaskReportService({
        summarize: async () => {
            calls++;

            return {
                answer: JSON.stringify({
                    summary: "The research identifies an important result.",
                    findings: [
                        calls === 1
                            ? "Source: https://fake-source.test/report"
                            : "Source: https://example.test/report"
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
        fetchSources: async sources => [{
            title: sources[0].title,
            url: sources[0].url,
            status: "retrieved",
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
                    findings: ["The original search returned an insulation source."],
                    comparisons: [],
                    conclusions: [],
                    missingInformation: ["The source page could not be retrieved."]
                })
            };
        }
    });

    await service(
        { id: 902, title: "Compare insulation options", description: "Research insulation" },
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
        fetchSources: async sources => {
            receivedSources = sources;
            return [];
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

test("passes source evidence to both report generation and repair", async () => {
    let calls = 0;
    const capturedMessages = [];

    const service = createTaskReportService({
        fetchSources: async sources => [{
            ...sources[0],
            status: "retrieved",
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