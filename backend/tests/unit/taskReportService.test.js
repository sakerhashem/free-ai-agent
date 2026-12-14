const test = require("node:test");
const assert = require("node:assert/strict");
const { createTaskReportService, parseReport, buildEvidenceMessages } = require("../../src/services/taskReportService");

const task = { title: "Compare insulation options", description: "Research stored results only" };

test("creates a structured report only from completed stored step outputs", async () => {
    let messages;
    const createReport = createTaskReportService({
        summarize: async value => {
            messages = value;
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
    const output = { title: "Study", url: "https://example.test/study", value: 12 };
    const report = await createReport(task, [
        { stepNumber: 2, status: "completed", title: "Second", toolName: "web_search", output },
        { stepNumber: 1, status: "failed", title: "Failed", output: { invented: false } }
    ]);

    assert.ok(messages.some(message => message.content.includes("https://example.test/study")));
    assert.equal(report.format, "task-final-report-v1");
    assert.equal(report.provider, "groq");
    assert.equal(report.summary, "The stored result describes one option.");
    assert.deepEqual(report.stepResults, [{ stepNumber: 2, title: "Second", toolName: "web_search", output }]);
    assert.deepEqual(report.missingInformation, []);
    assert.equal(report.generatedAt, "2026-01-02T03:04:05.000Z");
});

test("states missing outputs explicitly and validates report output", async () => {
    const createReport = createTaskReportService({
        summarize: async () => ({ answer: JSON.stringify({ summary: "Evidence is limited." }) })
    });
    const report = await createReport(task, [
        { stepNumber: 1, status: "completed", title: "No output", output: null }
    ]);
    assert.deepEqual(report.missingInformation, ["Step 1 has no stored output; its result is unavailable."]);
    assert.deepEqual(report.stepResults[0].output, null);
    assert.throws(() => parseReport("not json"), /not valid JSON/);
    assert.throws(() => parseReport(JSON.stringify({ summary: "ok", findings: "not a list" })), /findings/);
});

test("propagates provider failures so the execution retry path can resume", async () => {
    const providerError = Object.assign(new Error("rate limited"), { status: 429, errorCategory: "rate_limited" });
    const createReport = createTaskReportService({ summarize: async () => { throw providerError; } });
    await assert.rejects(createReport(task, []), error => error === providerError);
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
});

test("retains a previous non-report result inside the generated report", async () => {
    const previousResult = { historical: "keep this data" };
    const createReport = createTaskReportService({
        summarize: async () => ({ answer: JSON.stringify({ summary: "Current report" }) })
    });
    const report = await createReport({ ...task, result: previousResult }, []);
    assert.deepEqual(report.preservedPreviousResult, previousResult);
});
