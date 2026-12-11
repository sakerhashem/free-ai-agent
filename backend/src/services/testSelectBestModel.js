
const selectBestModel = require("./selectBestModel");

const testModels = [
    {
        provider: "Groq",
        id: "openai/gpt-oss-120b",
        available: true,
        pricingStatus: "free",
        contextLength: 131072
    },
    {
        provider: "Groq",
        id: "openai/gpt-oss-20b",
        available: true,
        pricingStatus: "free",
        contextLength: 131072
    },
    {
        provider: "OpenRouter",
        id: "meta/muse-ember-1.1:free",
        available: true,
        pricingStatus: "free",
        contextLength: 1048576
    },
    {
        provider: "OpenRouter",
        id: "recursive/flint-v1.1:free",
        available: false,
        pricingStatus: "free",
        contextLength: 262144
    }
];


const testCases = [
    { task: "coding", expected: "OpenRouter" },
    { task: "reasoning", expected: "Groq" },
    { task: "general", expected: "OpenRouter" }
];

for (const test of testCases) {
    const result = selectBestModel(testModels, test.task);

    console.log({
        task: test.task,
        expected: test.expected,
        actual: result?.provider ?? null,
        passed: result?.provider === test.expected
    });
}

// Test: geen beschikbare gratis modellen
const unavailableModels = testModels.map(model => ({
    ...model,
    available: false
}));

const emptyResult = selectBestModel(unavailableModels, "general");

console.log({
    test: "No available models",
    expected: null,
    actual: emptyResult,
    passed: emptyResult === null
});
