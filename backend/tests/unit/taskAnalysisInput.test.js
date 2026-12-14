const test = require("node:test");
const assert = require("node:assert/strict");
const { buildAnalysisText, MAX_ANALYSIS_INPUT_CHARS } = require("../../src/services/taskExecutionService");
const { validateAnalysisInput } = require("../../src/services/taskTools");

function searchStep(stepNumber, query, results) {
    return {
        stepNumber,
        status: "completed",
        toolName: "web_search",
        description: query,
        output: { query, results }
    };
}

function result(title, url, snippet) {
    return { title, url, domain: new URL(url).hostname, snippet };
}

test("keeps oversized research input at 5000 characters while retaining later query sources", () => {
    const task = {
        title: "Solar and wind deployment in Belgium",
        description: "Compare reliable evidence about current solar and wind deployment in Belgium."
    };
    const steps = [
        searchStep(1, "solar deployment Belgium historical capacity", Array.from({ length: 5 }, (_, index) =>
            result(`Solar report ${index + 1}`, `https://solar.example.org/report-${index + 1}`, "Solar deployment evidence. ".repeat(30)))),
        searchStep(2, "wind deployment Belgium current capacity", Array.from({ length: 5 }, (_, index) =>
            result(`Wind report ${index + 1}`, `https://wind.example.org/report-${index + 1}`, "Wind deployment evidence. ".repeat(30)))),
        searchStep(3, "solar installation capacity Belgium", Array.from({ length: 5 }, (_, index) =>
            result(`Installation report ${index + 1}`, `https://install.example.org/report-${index + 1}`, "Solar installation capacity. ".repeat(30)))),
        searchStep(4, "Belgium grid integration renewable capacity", Array.from({ length: 5 }, (_, index) =>
            result(`Grid report ${index + 1}`, `https://grid.example.org/report-${index + 1}`, "Grid integration renewable capacity. ".repeat(30)))),
        { stepNumber: 5, status: "pending", toolName: "analyze_text", description: "Compare current solar and wind capacity." }
    ];
    const text = buildAnalysisText({ ...task, steps }, steps[4]);

    assert.ok(text.length <= MAX_ANALYSIS_INPUT_CHARS);
    assert.doesNotThrow(() => validateAnalysisInput({ text }));
    assert.match(text, /https:\/\/solar\.example\.org\/report-1/);
    assert.match(text, /https:\/\/wind\.example\.org\/report-1/);
    assert.match(text, /https:\/\/grid\.example\.org\/report-1/);
    assert.match(text, /Solar report 1/);
    assert.match(text, /Wind report 1/);
    assert.match(text, /More search results omitted/);
});

test("preserves multiple Tavily results from a search step in valid analysis text", () => {
    const first = searchStep(1, "solar energy Belgium", [
        result("Belgian solar report", "https://energy.example.org/solar", "Installed solar capacity increased."),
        result("Grid study", "https://grid.example.org/study", "Grid integration and solar output are reported.")
    ]);
    const next = { stepNumber: 2, status: "pending", toolName: "analyze_text", description: "Compare source findings." };
    const text = buildAnalysisText({ title: "Solar energy Belgium", description: "Compare sources", steps: [first] }, next);
    assert.match(text, /https:\/\/energy\.example\.org\/solar/);
    assert.match(text, /https:\/\/grid\.example\.org\/study/);
    assert.doesNotThrow(() => validateAnalysisInput({ text }));
});

test("prioritizes task-relevant results when the analysis budget is constrained", () => {
    const results = [
        result("Gardening tips", `https://garden.example.org/${"g".repeat(800)}`, "Flowering plants and soil advice."),
        result("Belgium solar capacity statistics", `https://energy.example.org/${"s".repeat(800)}`, "Belgian solar generation and installed capacity figures."),
        result("Cooking guide", `https://food.example.org/${"c".repeat(800)}`, "Recipes and kitchen advice."),
        result("Travel guide", `https://travel.example.org/${"t".repeat(800)}`, "Hotels and travel destinations."),
        result("Fashion trends", `https://style.example.org/${"f".repeat(800)}`, "Clothing and fashion news.")
    ];
    const search = searchStep(1, "solar capacity Belgium", results);
    const next = { stepNumber: 2, status: "pending", toolName: "analyze_text", description: "Summarize solar capacity evidence in Belgium." };
    const text = buildAnalysisText({
        title: "Solar capacity in Belgium",
        description: "Find current Belgian solar capacity and generation evidence.",
        steps: [search]
    }, next);

    assert.ok(text.length <= MAX_ANALYSIS_INPUT_CHARS);
    assert.match(text, /Belgium solar capacity statistics/);
    assert.match(text, /https:\/\/energy\.example\.org/);
});

test("uses a clear analysis description when earlier searches have no results", () => {
    const emptySearch = searchStep(1, "no results query", []);
    const next = { stepNumber: 2, status: "pending", toolName: "analyze_text", description: "Review the available evidence." };
    const text = buildAnalysisText({ title: "Research", description: "", steps: [emptySearch] }, next);
    assert.equal(text, next.description);
    assert.doesNotThrow(() => validateAnalysisInput({ text }));
    assert.throws(() => validateAnalysisInput({ text: buildAnalysisText({}, { ...next, description: "" }) }), /1 to 5000 characters/);
});

test("accepts input of exactly 5000 characters", () => {
    const text = buildAnalysisText({}, { stepNumber: 1, description: "x".repeat(5000) });
    assert.equal(text.length, 5000);
    assert.equal(validateAnalysisInput({ text }).text.length, 5000);
});
