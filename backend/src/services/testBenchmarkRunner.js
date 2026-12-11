require("dotenv").config();

const runBenchmarks = require("./benchmarkRunner");

async function start() {
    try {
        await runBenchmarks();
    } catch (error) {
        console.error("Benchmark runner failed:", error.message);
    }
}

start();