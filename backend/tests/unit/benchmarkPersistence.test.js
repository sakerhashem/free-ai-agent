
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    createBenchmarkPersistence
} = require("../../src/services/benchmarkPersistence");

function createFakePrisma() {
    const calls = {
        create: [],
        update: [],
        findUnique: [],
        results: []
    };

    const prisma = {
        benchmarkRun: {
            create: async ({ data }) => {
                calls.create.push(data);

                return {
                    id: "run-123",
                    status: data.status,
                    startedAt: new Date()
                };
            },

            findUnique: async args => {
                calls.findUnique.push(args);

                return {
                    startedAt: new Date(Date.now() - 5000)
                };
            },

            update: async ({ where, data }) => {
                calls.update.push({ where, data });
                return { id: where.id, ...data };
            }
        },

        aIModel: {
            findUnique: async () => ({
                id: "model-123"
            })
        },

        benchmarkResult: {
            create: async ({ data }) => {
                calls.results.push(data);
                return data;
            }
        },

        $transaction: async callback => callback({
            aIModel: prisma.aIModel,
            benchmarkResult: prisma.benchmarkResult
        })
    };

    return { prisma, calls };
}

describe("benchmarkPersistence", () => {
    it("creates a benchmark run with running status", async () => {
        const { prisma, calls } = createFakePrisma();
        const persistence = createBenchmarkPersistence(prisma);

        const run = await persistence.startBenchmarkRun();

        assert.equal(run.id, "run-123");
        assert.equal(run.status, "running");
        assert.equal(calls.create.length, 1);
        assert.equal(calls.create[0].status, "running");
    });

    it("saves benchmark results inside a transaction", async () => {
        const { prisma, calls } = createFakePrisma();
        const persistence = createBenchmarkPersistence(prisma);

        const results = [
            {
                provider: "Groq",
                model: "openai/gpt-oss-20b",
                category: "coding",
                success: true,
                responseTime: 500,
                error: null
            }
        ];

        await persistence.saveBenchmarkResults("run-123", results);

        assert.equal(calls.results.length, 1);
        assert.equal(calls.results[0].benchmarkRunId, "run-123");
        assert.equal(calls.results[0].aiModelId, "model-123");
        assert.equal(calls.results[0].success, true);
    });

    it("throws when a model cannot be found", async () => {
        const { prisma } = createFakePrisma();

        prisma.aIModel.findUnique = async () => null;

        const persistence = createBenchmarkPersistence(prisma);

        await assert.rejects(
            persistence.saveBenchmarkResults("run-123", [
                {
                    provider: "Unknown",
                    model: "missing-model",
                    category: "coding",
                    success: false,
                    responseTime: 0
                }
            ]),
            /Model not found in database/
        );
    });

    it("completes a benchmark run with correct statistics", async () => {
        const { prisma, calls } = createFakePrisma();
        const persistence = createBenchmarkPersistence(prisma);

        const results = [
            { success: true },
            { success: true },
            { success: false }
        ];

        const completed = await persistence.completeBenchmarkRun(
            "run-123",
            results
        );

        assert.equal(completed.status, "completed");
        assert.equal(completed.totalTests, 3);
        assert.equal(completed.successfulTests, 2);
        assert.equal(completed.failedTests, 1);
        assert.ok(completed.durationMs >= 0);
        assert.ok(completed.completedAt instanceof Date);
        assert.equal(calls.update.length, 1);
    });

    it("marks a benchmark run as failed", async () => {
        const { prisma } = createFakePrisma();
        const persistence = createBenchmarkPersistence(prisma);

        const failed = await persistence.failBenchmarkRun(
            "run-123",
            new Error("Provider unavailable")
        );

        assert.equal(failed.status, "failed");
        assert.equal(failed.error, "Provider unavailable");
        assert.ok(failed.durationMs >= 0);
        assert.ok(failed.completedAt instanceof Date);
    });

    it("throws when completing an unknown benchmark run", async () => {
        const { prisma } = createFakePrisma();

        prisma.benchmarkRun.findUnique = async () => null;

        const persistence = createBenchmarkPersistence(prisma);

        await assert.rejects(
            persistence.completeBenchmarkRun("unknown-run", []),
            /Benchmark run not found/
        );
    });

    it("throws when failing an unknown benchmark run", async () => {
        const { prisma } = createFakePrisma();

        prisma.benchmarkRun.findUnique = async () => null;

        const persistence = createBenchmarkPersistence(prisma);

        await assert.rejects(
            persistence.failBenchmarkRun(
                "unknown-run",
                new Error("Test error")
            ),
            /Benchmark run not found/
        );
    });
});
