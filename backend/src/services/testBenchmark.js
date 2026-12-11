
require("dotenv").config();

const benchmarkModel = require("./benchmarkService");

const testModel = {
    provider: "Groq",
    id: "openai/gpt-oss-20b"
};

const testCase = {
    category: "coding",
    prompt: "Write a JavaScript function that adds two numbers. Return only the code."
};

async function runTest() {
    console.log("Starting benchmark...\n");

    const result = await benchmarkModel(testModel, testCase);

    console.log("Benchmark result:");
    console.log(result);
}

runTest();
