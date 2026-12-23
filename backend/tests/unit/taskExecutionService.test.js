const test = require("node:test");
const assert = require("node:assert/strict");
const { createTaskExecutionService, buildAnalysisText } = require("../../src/services/taskExecutionService");
const { SAFE_TOOLS, createWebSearch } = require("../../src/services/taskTools");
const { buildClaimEvidenceSnapshot } = require("../../src/services/taskReportService");
const {
    signFinalReport,
    renderVerifiedClaimText,
    buildVerifiedSummary,
    buildClaimMissingInformation
} = require("../../src/services/taskResultValidation");

const silentLogger = { info() {}, warn() {}, error() {} };
process.env.TASK_REPORT_HMAC_SECRET = "test-only-report-signing-secret-32-bytes-minimum";

function makeSignedV2Report(steps, fields = {}) {
    const originalClaimText = "No source-backed research finding was verified.";
    const claimEvidence = [{
        claimId: "C1",
        claimText: renderVerifiedClaimText(originalClaimText, "insufficient_evidence"),
        originalClaimText,
        reportSection: "findings",
        reportIndex: 0,
        validationStatus: "insufficient_evidence",
        sourceUrls: [],
        evidenceQuotes: [],
        sourceAssessments: []
    }];
    return signFinalReport({
        format: "task-final-report-v2",
        taskId: "task-1",
        findings: [claimEvidence[0].claimText],
        comparisons: [],
        conclusions: [],
        missingInformation: buildClaimMissingInformation(claimEvidence),
        claimEvidenceVersion: 2,
        claimEvidence,
        claimEvidenceSnapshot: { sources: [] },
        stepResults: steps.map(step => ({
            stepNumber: step.stepNumber,
            output: step.output
        })),
        ...fields,
        summary: buildVerifiedSummary(claimEvidence)
    });
}

function makeStep(number, options = {}) {
    return {
        id: `step-${number}`,
        taskId: "task-1",
        stepNumber: number,
        title: `Step ${number}`,
        description: "Renewable energy Belgium",
        toolName: "analyze_text",
        input: null,
        status: "pending",
        attempts: 0,
        maxAttempts: 3,
        requiresApproval: false,
        approvalStatus: "not_required",
        output: null,
        error: null,
        ...options
    };
}

function matches(record, where) {
    if (!where) return true;
    if (where.OR && !where.OR.some(part => matches(record, part))) return false;
    for (const [key, condition] of Object.entries(where)) {
        if (key === "OR") continue;
        const actual = record[key];
        if (condition && typeof condition === "object" && !(condition instanceof Date)) {
            if (Object.hasOwn(condition, "in") && !condition.in.includes(actual)) return false;
            if (Object.hasOwn(condition, "lt") && !(actual < condition.lt)) return false;
            if (Object.hasOwn(condition, "gte") && !(actual >= condition.gte)) return false;
            if (Object.hasOwn(condition, "lte") && !(actual <= condition.lte)) return false;
            if (Object.hasOwn(condition, "gt") && !(actual > condition.gt)) return false;
            if (Object.hasOwn(condition, "notIn") && condition.notIn.includes(actual)) return false;
        } else if (actual !== condition) {
            return false;
        }
    }
    return true;
}

function fakePrisma({ steps = [makeStep(1)], task = {}, failStepUpdate } = {}) {
    const state = {
        task: {
            id: "task-1",
            title: "Research renewables",
            description: "Research renewable energy adoption in Belgium.",
            autoRun: true,
            status: "planned",
            progress: 0,
            plan: { steps },
            attempts: 0,
            maxAttempts: 3,
            requiresApproval: false,
            approvalStatus: "not_required",
            workerId: null,
            leaseExpiresAt: null,
            startedAt: null,
            error: null,
            ...task
        },
        steps: steps.map(step => ({ ...step })),
        progressHistory: []
    };

    const client = {
        state,
        agentTask: {
            findUnique: async ({ where }) => where.id === state.task.id
                ? { ...state.task, steps: state.steps.map(step => ({ ...step })).sort((a, b) => a.stepNumber - b.stepNumber) }
                : null,
            updateMany: async ({ where, data }) => {
                if (!matches(state.task, where)) return { count: 0 };
                for (const [key, value] of Object.entries(data)) {
                    state.task[key] = value && typeof value === "object" && Object.hasOwn(value, "increment")
                        ? (state.task[key] || 0) + value.increment
                        : value && typeof value === "object" && Object.hasOwn(value, "decrement")
                            ? (state.task[key] || 0) - value.decrement
                            : value;
                }
                if (Object.hasOwn(data, "progress")) state.progressHistory.push(data.progress);
                return { count: 1 };
            }
        },
        agentTaskStep: {
            findUnique: async ({ where }) => state.steps.find(step => step.id === where.id) || null,
            count: async ({ where }) => state.steps.filter(step => matches(step, where)).length,
            updateMany: async ({ where, data }) => {
                if (failStepUpdate?.(where, data)) throw new Error("database step update failed");
                const record = state.steps.find(step => matches(step, where));
                if (!record) return { count: 0 };
                for (const [key, value] of Object.entries(data)) {
                    record[key] = value && typeof value === "object" && Object.hasOwn(value, "increment")
                        ? (record[key] || 0) + value.increment
                        : value && typeof value === "object" && Object.hasOwn(value, "decrement")
                            ? (record[key] || 0) - value.decrement
                            : value;
                }
                return { count: 1 };
            }
        }
    };
    client.$transaction = operation => operation(client);
    return client;
}

function makeService(prismaClient, tools, extras = {}) {
    return createTaskExecutionService({
        prismaClient,
        tools,
        createReport: async (_task, steps) => makeSignedV2Report(steps),
        loggerInstance: silentLogger,
        sleep: async () => {},
        makeWorkerId: () => "worker-test",
        ...extras
    });
}

const textTool = {
    validateInput(input) {
        if (!input || typeof input.text !== "string" || input.text.length > 100) {
            throw new TypeError("invalid text input");
        }
        return input;
    },
    execute(input) {
        return { analyzed: input.text };
    }
};

test("read-only plan preflight accepts valid plans and rejects invalid tool configuration", async () => {
    const validDb = fakePrisma();
    const valid = await makeService(validDb, { analyze_text: textTool }).validateTaskPlan("task-1");
    assert.equal(valid.kind, "valid");
    assert.equal(valid.valid, true);
    assert.equal(validDb.state.task.status, "planned");
    assert.equal(validDb.state.task.attempts, 0);

    const invalidDb = fakePrisma({ steps: [makeStep(1, { toolName: "shell" })] });
    const invalid = await makeService(invalidDb, {}).validateTaskPlan("task-1");
    assert.equal(invalid.kind, "invalid");
    assert.equal(invalid.valid, false);
    assert.match(invalid.error, /not allowed/i);
    assert.equal(invalidDb.state.task.status, "planned");
    assert.equal(invalidDb.state.task.attempts, 0);
});

test("read-only plan preflight reports dependency errors without mutating task state", async () => {
    const steps = [
        makeStep(1, { stepNumber: 1 }),
        makeStep(2, { stepNumber: 2, dependsOn: [3] })
    ];
    const db = fakePrisma({ steps });
    const result = await makeService(db, { analyze_text: textTool }).validateTaskPlan("task-1");

    assert.equal(result.kind, "invalid");
    assert.match(result.error, /dependenc/i);
    assert.equal(db.state.task.status, "planned");
    assert.equal(db.state.task.attempts, 0);
});

test("read-only step selector chooses the first eligible persisted step", async () => {
    const steps = [
        makeStep(1, { status: "completed", output: { analyzed: "done" } }),
        makeStep(2, { stepNumber: 2, input: { text: "next step" } }),
        makeStep(3, { stepNumber: 3, dependsOn: [2] })
    ];
    const db = fakePrisma({ steps });
    const result = await makeService(db, { analyze_text: textTool }).selectNextTaskStep("task-1");

    assert.equal(result.kind, "selected");
    assert.deepEqual(result.step, {
        id: "step-2",
        stepNumber: 2,
        toolName: "analyze_text",
        status: "pending"
    });
    assert.equal(db.state.task.status, "planned");
    assert.equal(db.state.task.attempts, 0);
    assert.equal(db.state.steps[1].status, "pending");
});

test("read-only step selector reports completed plans without selecting a step", async () => {
    const completedDb = fakePrisma({
        steps: [makeStep(1, { status: "completed", output: { analyzed: "done" } })],
        task: { status: "planned" }
    });
    const completed = await makeService(completedDb, { analyze_text: textTool }).selectNextTaskStep("task-1");
    assert.equal(completed.kind, "all_steps_completed");
    assert.equal(completed.step, null);
    assert.equal(completedDb.state.task.attempts, 0);
});

test("executes an allowlisted step and persists output, status, and completion", async () => {
    const db = fakePrisma();
    const service = makeService(db, { analyze_text: textTool });

    const result = await service.executeTask("task-1");

    assert.equal(result.kind, "completed");
    assert.equal(db.state.steps[0].status, "completed");
    assert.equal(db.state.steps[0].attempts, 1);
    assert.deepEqual(db.state.steps[0].output, { analyzed: "Renewable energy Belgium" });
    assert.equal(db.state.task.status, "completed");
    assert.equal(db.state.task.progress, 100);
    assert.match(db.state.task.result.summary, /0 supported/);
});

test("validates and persists signed claim evidence through the executor route", async () => {
    const url = "https://example.test/verified";
    const quote = "The source confirms the verified finding in full.";
    const steps = [
        makeStep(1, {
            toolName: "web_search",
            input: { query: "renewable energy Belgium" }
        }),
        makeStep(2, {
            toolName: "analyze_text",
            input: { text: "Renewable energy Belgium" }
        })
    ];
    const db = fakePrisma({ steps });
    const service = makeService(db, {
        web_search: {
            validateInput: input => input,
            execute: () => ({
                query: "renewable energy Belgium",
                results: [{ title: "Evidence", url, snippet: "untrusted snippet" }]
            })
        },
        analyze_text: textTool
    }, {
        createReport: async (task, storedSteps) => {
            const claimEvidence = [{
                claimId: "C1",
                claimText: "The source confirms the verified finding.",
                originalClaimText: "The source confirms the verified finding.",
                reportSection: "findings",
                reportIndex: 0,
                validationStatus: "supported",
                sourceUrls: [url],
                evidenceQuotes: [{ sourceUrl: url, quote }],
                sourceAssessments: [{ sourceUrl: url, status: "supported" }]
            }];
            const evidenceSource = {
                url,
                requestedUrl: url,
                redirectChain: [url],
                status: "retrieved",
                qualityStatus: "relevant",
                textTruncated: false,
                text: `Evidence: ${quote}`
            };
            return signFinalReport({
                format: "task-final-report-v2",
                taskId: task.id,
                summary: buildVerifiedSummary(claimEvidence),
                findings: ["The source confirms the verified finding."],
                comparisons: [],
                conclusions: [],
                missingInformation: [],
                claimEvidenceVersion: 2,
                claimEvidence,
                claimEvidenceSnapshot: buildClaimEvidenceSnapshot(claimEvidence, [evidenceSource]),
                stepResults: storedSteps.map(step => ({
                    stepNumber: step.stepNumber,
                    output: step.output
                }))
            });
        }
    });

    const result = await service.executeTask("task-1");

    assert.equal(result.kind, "completed");
    assert.equal(db.state.task.result.format, "task-final-report-v2");
    assert.equal(db.state.task.result.claimEvidence[0].claimId, "C1");
    assert.equal(db.state.task.result.claimEvidenceSnapshot.sources[0].url, url);
    assert.equal(db.state.task.result.stepResults.length, 2);
});

test("rejects a newly generated legacy report instead of persisting it without claim evidence", async () => {
    const db = fakePrisma();
    const result = {
        format: "task-final-report-v1",
        summary: "A legacy-shaped generated report.",
        findings: [],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [{ stepNumber: 1, output: { analyzed: "Renewable energy Belgium" } }]
    };
    const service = makeService(db, { analyze_text: textTool }, {
        createReport: async () => result
    });

    await assert.rejects(service.executeTask("task-1"), /Final report is incomplete/);
    assert.equal(db.state.task.status, "failed");
    assert.equal(db.state.task.result, undefined);
});

test("rejects a newly generated v2 report without a signed task binding", async () => {
    const db = fakePrisma();
    const service = makeService(db, { analyze_text: textTool }, {
        createReport: async (_task, steps) => {
            const report = makeSignedV2Report(steps);
            delete report.taskId;
            return signFinalReport(report);
        }
    });

    await assert.rejects(service.executeTask("task-1"), /Final report is incomplete/);
    assert.equal(db.state.task.status, "failed");
    assert.equal(db.state.task.result, undefined);
});

test("starts a fresh execution budget for a persisted plan from the previous retry semantics", async () => {
    const db = fakePrisma({ task: { attempts: 3, maxAttempts: 3 } });
    const result = await makeService(db, { analyze_text: textTool }).executeTask("task-1");

    assert.equal(result.kind, "completed");
    assert.equal(db.state.task.attempts, 1);
    assert.equal(db.state.task.maxAttempts, 3);
});

test("rejects an unallowlisted tool without invoking a tool", async () => {
    const db = fakePrisma({ steps: [makeStep(1, { toolName: "shell" })] });
    let invoked = false;
    const service = makeService(db, { analyze_text: { ...textTool, execute: () => { invoked = true; } } });

    const result = await service.executeTask("task-1");

    assert.equal(result.kind, "failed");
    assert.equal(invoked, false);
    assert.equal(db.state.steps[0].status, "failed");
    assert.match(db.state.steps[0].error, /not allowed/);
});

test("preflights the full plan so a later invalid tool prevents all step execution", async () => {
    const db = fakePrisma({ steps: [
        makeStep(1),
        makeStep(2, { toolName: null })
    ] });
    let calls = 0;
    const result = await makeService(db, {
        analyze_text: { ...textTool, execute: input => { calls += 1; return { analyzed: input.text }; } }
    }).executeTask("task-1");

    assert.equal(result.kind, "failed");
    assert.equal(calls, 0);
    assert.equal(db.state.steps[0].status, "pending");
    assert.equal(db.state.steps[1].status, "failed");
    assert.equal(db.state.task.status, "failed");
});

test("validates input independently of the plan before execution", async () => {
    const db = fakePrisma({ steps: [makeStep(1, { input: { text: "ok", command: "rm" } })] });
    let invoked = false;
    const service = makeService(db, { analyze_text: { validateInput: () => { throw new Error("unsupported fields"); }, execute: () => { invoked = true; } } });

    const result = await service.executeTask("task-1");

    assert.equal(result.kind, "failed");
    assert.equal(invoked, false);
    assert.match(db.state.steps[0].error, /unsupported fields/);
});

test("retries a transient failure and then completes the step", async () => {
    const db = fakePrisma();
    let calls = 0;
    const retryTool = {
        validateInput: textTool.validateInput,
        execute: () => {
            calls += 1;
            if (calls === 1) throw new Error("temporary lookup failure");
            return { analysis: "Evidence found" };
        }
    };

    const result = await makeService(db, { analyze_text: retryTool }).executeTask("task-1");

    assert.equal(result.kind, "completed");
    assert.equal(calls, 2);
    assert.equal(db.state.steps[0].attempts, 2);
    assert.equal(db.state.steps[0].status, "completed");
    assert.equal(db.state.steps[0].error, null);
});

test("defers a 429 step with Retry-After instead of burning immediate attempts", async () => {
    const clock = new Date("2026-03-01T00:00:00.000Z");
    const db = fakePrisma();
    let calls = 0;
    const rateLimitedTool = {
        validateInput: textTool.validateInput,
        execute: () => {
            calls += 1;
            const error = new Error("Tavily Search request failed: HTTP 429");
            error.name = "ExternalServiceError";
            error.service = "Tavily Search";
            error.status = 429;
            error.errorCategory = "rate_limited";
            error.retryAfterMs = 45000;
            error.rateLimitDelayMs = 5000;
            throw error;
        }
    };

    const result = await makeService(db, { analyze_text: rateLimitedTool }, {
        now: () => clock,
        random: () => 0.5
    }).executeTask("task-1");

    assert.equal(result.kind, "rate_limited");
    assert.equal(result.service, "Tavily Search");
    assert.equal(result.httpStatus, 429);
    assert.equal(result.retryAfterMs, 45000);
    assert.equal(result.retryDelayMs, 45000);
    assert.equal(calls, 1);
    assert.equal(db.state.steps[0].attempts, 1);
    assert.equal(db.state.steps[0].status, "retrying");
    assert.equal(db.state.task.status, "execution_failed");
    assert.equal(db.state.task.nextRunAt.getTime(), clock.getTime() + 45000);
});

test("resumes after a rate limit without re-running an already completed step", async () => {
    const clock = new Date("2026-03-01T00:00:00.000Z");
    const db = fakePrisma({ steps: [
        makeStep(1, { status: "completed", attempts: 1, output: { evidence: "saved" } }),
        makeStep(2, { status: "retrying", attempts: 1 })
    ] });
    const calls = [];
    const tools = {
        analyze_text: {
            validateInput: textTool.validateInput,
            execute: input => {
                calls.push(input.text);
                return { analyzed: input.text };
            }
        }
    };
    const service = makeService(db, tools, { now: () => clock });

    const result = await service.executeTask("task-1");

    assert.equal(result.kind, "completed");
    assert.deepEqual(calls, ["Renewable energy Belgium"]);
    assert.equal(db.state.steps[0].status, "completed");
    assert.deepEqual(db.state.steps[0].output, { evidence: "saved" });
    assert.equal(db.state.steps[1].status, "completed");
});

test("does not retry permanent external HTTP errors", async () => {
    const db = fakePrisma();
    let calls = 0;
    const permanentFailure = {
        validateInput: textTool.validateInput,
        execute: () => {
            calls += 1;
            const error = new Error("Tavily Search request failed: HTTP 400");
            error.service = "Tavily Search";
            error.status = 400;
            throw error;
        }
    };

    const result = await makeService(db, { analyze_text: permanentFailure }).executeTask("task-1");

    assert.equal(result.kind, "failed");
    assert.equal(result.errorCategory, "permanent");
    assert.equal(calls, 1);
    assert.equal(db.state.steps[0].status, "failed");
    assert.equal(db.state.task.status, "failed");
});

test("stops after the step maximum attempts and records the error", async () => {
    const db = fakePrisma({ steps: [makeStep(1, { maxAttempts: 2 })] });
    let calls = 0;
    const failingTool = {
        validateInput: textTool.validateInput,
        execute: () => { calls += 1; throw new Error("source unavailable"); }
    };

    const result = await makeService(db, { analyze_text: failingTool }).executeTask("task-1");

    assert.equal(result.kind, "failed");
    assert.equal(calls, 2);
    assert.equal(db.state.steps[0].attempts, 2);
    assert.equal(db.state.steps[0].status, "failed");
    assert.equal(db.state.task.status, "failed");
    assert.match(db.state.steps[0].error, /source unavailable/);
});

test("does not start another execution after the task maximum attempts", async () => {
    const db = fakePrisma({ task: { status: "execution_failed", attempts: 3, maxAttempts: 3 } });
    let invoked = false;
    const result = await makeService(db, {
        analyze_text: { ...textTool, execute: () => { invoked = true; } }
    }).executeTask("task-1");

    assert.equal(result.kind, "failed");
    assert.equal(invoked, false);
    assert.equal(db.state.task.status, "failed");
    assert.match(db.state.task.error, /Maximum task attempts/);
});

test("checks cancellation after a tool returns and does not complete the task", async () => {
    const db = fakePrisma();
    const cancelTool = {
        validateInput: textTool.validateInput,
        execute: () => {
            db.state.task.status = "cancelled";
            db.state.steps[0].status = "cancelled";
            return { evidence: "read" };
        }
    };

    const result = await makeService(db, { analyze_text: cancelTool }).executeTask("task-1");

    assert.equal(result.kind, "cancelled");
    assert.equal(db.state.task.status, "cancelled");
    assert.equal(db.state.steps[0].status, "cancelled");
});

test("blocks task approval before any step runs", async () => {
    const db = fakePrisma({ task: { requiresApproval: true, approvalStatus: "pending" } });
    let invoked = false;
    const result = await makeService(db, {
        analyze_text: { ...textTool, execute: () => { invoked = true; } }
    }).executeTask("task-1");

    assert.equal(result.kind, "approval_required");
    assert.equal(invoked, false);
    assert.equal(db.state.task.status, "awaiting_approval");
});

test("blocks a step requiring approval and can resume after approval", async () => {
    const db = fakePrisma({ steps: [makeStep(1, { requiresApproval: true, approvalStatus: "pending" })] });
    let calls = 0;
    const service = makeService(db, { analyze_text: { ...textTool, execute: () => { calls += 1; return { analysis: "Evidence found" }; } } });

    const blocked = await service.executeTask("task-1");
    assert.equal(blocked.kind, "approval_required");
    assert.equal(db.state.steps[0].status, "awaiting_approval");
    assert.equal(calls, 0);

    db.state.task.approvalStatus = "approved";
    db.state.steps[0].approvalStatus = "approved";
    const resumed = await service.executeTask("task-1");
    assert.equal(resumed.kind, "completed");
    assert.equal(calls, 1);
});

test("prevents a second executor from running a leased task", async () => {
    const db = fakePrisma();
    let releaseTool;
    const toolGate = new Promise(resolve => { releaseTool = resolve; });
    let calls = 0;
    const service = makeService(db, {
        analyze_text: {
            validateInput: textTool.validateInput,
            execute: async () => { calls += 1; await toolGate; return { analysis: "Evidence found" }; }
        }
    });

    const first = service.executeTask("task-1");
    await new Promise(resolve => setImmediate(resolve));
    const second = await service.executeTask("task-1");
    releaseTool();
    const firstResult = await first;

    assert.equal(second.kind, "in_progress");
    assert.equal(firstResult.kind, "completed");
    assert.equal(calls, 1);
    assert.equal(db.state.steps[0].attempts, 1);
});

test("fences a stale worker result after another worker takes over the expired lease", async () => {
    let clock = new Date("2026-01-01T00:00:00.000Z");
    const db = fakePrisma();
    let releaseA;
    const gateA = new Promise(resolve => { releaseA = resolve; });
    let calls = 0;
    const tools = {
        analyze_text: {
            validateInput: textTool.validateInput,
            execute: async () => {
                calls += 1;
                if (calls === 1) {
                    await gateA;
                    return { winner: "worker-a" };
                }
                return { winner: "worker-b" };
            }
        }
    };
    const workerA = makeService(db, tools, { now: () => clock });
    const workerB = makeService(db, tools, { now: () => clock });

    const executionA = workerA.executeTask("task-1", { workerId: "worker-a", leaseDurationMs: 1000 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(db.state.steps[0].status, "running");

    clock = new Date(clock.getTime() + 16_000);
    const deferredB = await workerB.executeTask("task-1", { workerId: "worker-b", leaseDurationMs: 1000 });
    assert.equal(deferredB.kind, "in_progress");
    assert.equal(db.state.task.workerId, "worker-a");
    assert.equal(calls, 1);

    releaseA();
    const staleResult = await executionA;
    assert.equal(staleResult.kind, "in_progress");
    assert.equal(db.state.steps[0].status, "running");

    clock = new Date(clock.getTime() + 7 * 60 * 1000);
    const executionB = await workerB.executeTask("task-1", { workerId: "worker-b", leaseDurationMs: 1000 });
    assert.equal(executionB.kind, "completed");
    assert.deepEqual(db.state.steps[0].output, { winner: "worker-b" });
    assert.equal(db.state.task.status, "completed");
    assert.equal(calls, 2);
});

test("rejects unusable successful tool output and does not create a completed task", async () => {
    const db = fakePrisma({ steps: [makeStep(1, { toolName: "web_search" })] });
    const service = makeService(db, {
        web_search: {
            validateInput: value => value,
            execute: async () => ({ results: [] })
        }
    });

    const outcome = await service.executeTask("task-1");
    assert.equal(outcome.kind, "failed");
    assert.match(outcome.error, /no usable output/i);
    assert.equal(db.state.steps[0].status, "failed");
    assert.equal(db.state.task.status, "failed");
    assert.notEqual(db.state.task.status, "completed");
});

test("passes results from multiple web searches into a following analyze_text step", async () => {
    const db = fakePrisma({ steps: [
        makeStep(1, { toolName: "web_search", description: "solar energy capacity Belgium" }),
        makeStep(2, { toolName: "web_search", description: "wind energy capacity Belgium" }),
        makeStep(3, { toolName: "analyze_text", description: "Compare the solar and wind findings." })
    ] });
    const webSearch = createWebSearch({
        apiKey: "test-key",
        requestGate: { run: operation => operation() },
        httpPost: async (_url, body) => ({ data: { results: [{
            title: `${body.query} report`,
            url: `https://research.example.org/${body.query.split(" ")[0]}`,
            content: `${body.query} renewable generation data for Belgium.`
        }] } })
    });
    let analysisInput = "";
    const result = await makeService(db, {
        web_search: { validateInput: SAFE_TOOLS.web_search.validateInput, execute: webSearch },
        analyze_text: {
            validateInput: SAFE_TOOLS.analyze_text.validateInput,
            execute: input => {
                analysisInput = input.text;
                return SAFE_TOOLS.analyze_text.execute(input);
            }
        }
    }).executeTask("task-1");

    assert.equal(result.kind, "completed");
    assert.match(analysisInput, /solar energy capacity Belgium report/);
    assert.match(analysisInput, /wind energy capacity Belgium report/);
    assert.match(analysisInput, /research\.example\.org/);
});

test("passes extracted public webpage text into a following analyze_text step", async () => {
    const db = fakePrisma({ steps: [
        makeStep(1, { toolName: "web_extract", description: "https://research.example.org/report" }),
        makeStep(2, { toolName: "analyze_text", description: "Summarize the extracted report." })
    ] });
    let requestedUrl;
    let analysisInput = "";
    const result = await makeService(db, {
        web_extract: {
            validateInput: SAFE_TOOLS.web_extract.validateInput,
            execute: async input => {
                requestedUrl = input.url;
                return {
                    source: "Tavily Extract",
                    url: input.url,
                    title: "Energy report",
                    content: "The report states that renewable energy capacity increased across Belgium."
                };
            }
        },
        analyze_text: {
            validateInput: SAFE_TOOLS.analyze_text.validateInput,
            execute: input => {
                analysisInput = input.text;
                return SAFE_TOOLS.analyze_text.execute(input);
            }
        }
    }).executeTask("task-1");

    assert.equal(result.kind, "completed");
    assert.equal(requestedUrl, "https://research.example.org/report");
    assert.match(analysisInput, /Extracted public webpage content/);
    assert.match(analysisInput, /renewable energy capacity increased across Belgium/);
    assert.match(analysisInput, /untrusted reference data/);
});

test("recovers a running step after its task lease expires", async () => {
    const old = new Date(Date.now() - 8 * 60 * 1000);
    const db = fakePrisma({
        steps: [makeStep(1, { status: "running", attempts: 1, startedAt: old })],
        task: {
            status: "running",
            attempts: 1,
            workerId: "stale-worker",
            leaseExpiresAt: old,
            startedAt: old
        }
    });
    const result = await makeService(db, { analyze_text: textTool }).executeTask("task-1");

    assert.equal(result.kind, "completed");
    assert.equal(db.state.steps[0].status, "completed");
    assert.equal(db.state.steps[0].attempts, 2);
    assert.equal(db.state.task.status, "completed");
});

test("stores per-step progress and finishes only after all steps complete", async () => {
    const db = fakePrisma({ steps: [makeStep(1), makeStep(2)] });
    const result = await makeService(db, { analyze_text: textTool }).executeTask("task-1");

    assert.equal(result.kind, "completed");
    assert.deepEqual(db.state.progressHistory, [50, 100, 100]);
    assert.equal(db.state.steps.every(step => step.status === "completed"), true);
    assert.equal(db.state.task.progress, 100);
    assert.equal(db.state.task.status, "completed");
    assert.deepEqual(db.state.task.plan.steps.map(step => step.status), ["completed", "completed"]);
});

test("records database failures and releases the execution lease", async () => {
    const db = fakePrisma({
        failStepUpdate: (_where, data) => data.status === "running"
    });
    const service = makeService(db, { analyze_text: textTool });

    await assert.rejects(service.executeTask("task-1"), /database step update failed/);
    assert.equal(db.state.task.status, "execution_failed");
    assert.equal(db.state.task.workerId, null);
    assert.match(db.state.task.error, /database step update failed/);
});

test("defers manual execution until the persisted retry time without claiming the task", async () => {
    const now = new Date("2026-12-21T14:00:00.000Z");
    const retryAt = new Date("2026-12-21T14:05:00.000Z");
    const db = fakePrisma({
        task: {
            status: "planned",
            nextRunAt: retryAt,
            attempts: 0
        }
    });
    let toolCalls = 0;
    const result = await makeService(db, {
        analyze_text: { ...textTool, execute: () => { toolCalls += 1; return { analyzed: "unexpected" }; }
        }
    }, { now: () => now }).executeTask("task-1", { enforceNextRunAt: true });

    assert.equal(result.kind, "deferred");
    assert.equal(result.retryAt.toISOString(), retryAt.toISOString());
    assert.equal(db.state.task.status, "planned");
    assert.equal(db.state.task.attempts, 0);
    assert.equal(db.state.task.workerId, null);
    assert.equal(toolCalls, 0);
});

test("returns a cancelled task without trying to claim it", async () => {
    const db = fakePrisma({ task: { status: "cancelled" } });
    let invoked = false;
    const result = await makeService(db, {
        analyze_text: { ...textTool, execute: () => { invoked = true; } }
    }).executeTask("task-1");

    assert.equal(result.kind, "cancelled");
    assert.equal(invoked, false);
    assert.equal(db.state.task.attempts, 0);
});

test("defers a report-generation 429 without consuming task attempts or rerunning completed steps", async () => {
    const clock = new Date("2026-03-01T00:00:00.000Z");
    const persistedOutput = { analyzed: "All research steps were already persisted." };
    const db = fakePrisma({
        steps: [makeStep(1, {
            status: "completed",
            attempts: 1,
            output: persistedOutput,
            completedAt: clock
        })],
        task: {
            status: "execution_failed",
            attempts: 2,
            maxAttempts: 3
        }
    });
    let reportCalls = 0;
    const rateLimitError = Object.assign(
        new Error("All available models failed: provider rate limit"),
        {
            status: 429,
            errorCategory: "rate_limited",
            retryAfterMs: 45000,
            service: "Groq"
        }
    );
    const service = makeService(db, { analyze_text: textTool }, {
        now: () => clock,
        random: () => 0.5,
        createReport: async () => {
            reportCalls += 1;
            throw rateLimitError;
        }
    });

    await assert.rejects(service.executeTask("task-1"), /All available models failed/);

    assert.equal(reportCalls, 1);
    assert.equal(db.state.task.status, "execution_failed");
    assert.equal(db.state.task.attempts, 2);
    assert.equal(db.state.task.nextRunAt.getTime(), clock.getTime() + 45000);
    assert.equal(db.state.steps[0].status, "completed");
    assert.deepEqual(db.state.steps[0].output, persistedOutput);
    assert.equal(db.state.steps[0].attempts, 1);
});

test("defers transient claim verification failures without consuming task attempts or rerunning completed steps", async () => {
    const clock = new Date("2026-03-01T00:00:00.000Z");
    const persistedOutput = { analyzed: "All research steps were already persisted." };
    const db = fakePrisma({
        steps: [makeStep(1, {
            status: "completed",
            attempts: 1,
            output: persistedOutput,
            completedAt: clock
        })],
        task: {
            status: "execution_failed",
            attempts: 2,
            maxAttempts: 3
        }
    });
    let reportCalls = 0;
    const verificationError = Object.assign(
        new Error("All available free models are temporarily unavailable. Please try again later."),
        { service: "claim_verification", errorCategory: "transient" }
    );
    const service = makeService(db, { analyze_text: textTool }, {
        now: () => clock,
        random: () => 0.5,
        createReport: async () => {
            reportCalls += 1;
            throw verificationError;
        }
    });

    await assert.rejects(service.executeTask("task-1"), /temporarily unavailable/);

    assert.equal(reportCalls, 1);
    assert.equal(db.state.task.status, "execution_failed");
    assert.equal(db.state.task.attempts, 2);
    assert.ok(db.state.task.nextRunAt.getTime() > clock.getTime());
    assert.ok(db.state.task.nextRunAt.getTime() <= clock.getTime() + 60000);
    assert.equal(db.state.steps[0].status, "completed");
    assert.deepEqual(db.state.steps[0].output, persistedOutput);
    assert.equal(db.state.steps[0].attempts, 1);
});

test("defers report generation when every free model is in provider cooldown", async () => {
    const clock = new Date("2026-03-01T00:00:00.000Z");
    const persistedOutput = { analyzed: "All research steps were already persisted." };
    const db = fakePrisma({
        steps: [makeStep(1, {
            status: "completed",
            attempts: 1,
            output: persistedOutput,
            completedAt: clock
        })],
        task: {
            status: "execution_failed",
            attempts: 2,
            maxAttempts: 3
        }
    });
    const cooldownError = Object.assign(
        new Error("All available free models are temporarily unavailable. Please try again later."),
        { service: "model_provider_cooldown", errorCategory: "transient", retryAfterMs: 90000 }
    );
    const service = makeService(db, { analyze_text: textTool }, {
        now: () => clock,
        random: () => 0.5,
        createReport: async () => { throw cooldownError; }
    });

    const deferredError = await service.executeTask("task-1").then(
        () => null,
        error => error
    );

    assert.match(deferredError.message, /temporarily unavailable/);
    assert.equal(deferredError.deferred, true);
    assert.equal(deferredError.retryAt.getTime(), db.state.task.nextRunAt.getTime());
    assert.equal(db.state.task.status, "execution_failed");
    assert.equal(db.state.task.attempts, 2);
    assert.ok(db.state.task.nextRunAt.getTime() > clock.getTime());
    assert.equal(db.state.steps[0].status, "completed");
    assert.deepEqual(db.state.steps[0].output, persistedOutput);
    assert.equal(db.state.steps[0].attempts, 1);
});

test("does not mark a task complete when final report generation fails and preserves step output", async () => {
    const db = fakePrisma();
    const service = makeService(db, { analyze_text: textTool }, {
        createReport: async () => { throw new Error("report provider temporarily unavailable"); }
    });

    await assert.rejects(service.executeTask("task-1"), /report provider temporarily unavailable/);
    assert.equal(db.state.steps[0].status, "completed");
    assert.deepEqual(db.state.steps[0].output, { analyzed: "Renewable energy Belgium" });
    assert.equal(db.state.task.status, "execution_failed");
    assert.equal(db.state.task.result, undefined);
});

test("marks an invalid final report prompt permanently failed instead of scheduling a task retry", async () => {
    const db = fakePrisma();
    const promptError = Object.assign(new Error("Invalid conversation messages"), {
        errorCategory: "permanent",
        service: "task_report_prompt"
    });
    const service = makeService(db, { analyze_text: textTool }, {
        createReport: async () => { throw promptError; }
    });

    await assert.rejects(service.executeTask("task-1"), /Invalid conversation messages/);
    assert.equal(db.state.steps[0].status, "completed");
    assert.deepEqual(db.state.steps[0].output, { analyzed: "Renewable energy Belgium" });
    assert.equal(db.state.task.status, "failed");
});

test("retries report processing without repeating completed step actions", async () => {
    const db = fakePrisma();
    let toolCalls = 0;
    let reportCalls = 0;
    const service = makeService(db, {
        analyze_text: { ...textTool, execute: input => { toolCalls += 1; return { analyzed: input.text }; } }
    }, {
        createReport: async (_task, steps) => {
            reportCalls += 1;
            if (reportCalls === 1) throw new Error("temporary report failure");
            return makeSignedV2Report(steps);
        }
    });

    await assert.rejects(service.executeTask("task-1"), /temporary report failure/);
    const resumed = await service.executeTask("task-1");

    assert.equal(resumed.kind, "completed");
    assert.equal(toolCalls, 1);
    assert.equal(reportCalls, 2);
    assert.deepEqual(db.state.task.result.stepResults, [{ stepNumber: 1, output: { analyzed: "Renewable energy Belgium" } }]);
    assert.equal(db.state.steps[0].attempts, 1);
});

test("finalizes a 20-step task and retries a report failure without re-executing completed steps", async () => {
    const steps = Array.from({ length: 20 }, (_, index) => makeStep(index + 1, {
        status: "completed",
        attempts: 1,
        output: { analyzed: `Persisted research result ${index + 1}` },
        completedAt: new Date()
    }));
    const db = fakePrisma({ steps, task: { status: "execution_failed", attempts: 1 } });
    const executionLogs = [];
    let toolCalls = 0;
    let reportCalls = 0;
    const service = makeService(db, {
        analyze_text: { ...textTool, execute: input => { toolCalls += 1; return { analyzed: input.text }; } }
    }, {
        loggerInstance: {
            ...silentLogger,
            error: (message, metadata) => executionLogs.push({ message, metadata })
        },
        createReport: async (_task, storedSteps) => {
            reportCalls += 1;
            if (reportCalls === 1) throw new Error("temporary report provider failure");
            return makeSignedV2Report(storedSteps);
        }
    });

    await assert.rejects(service.executeTask("task-1"), /temporary report provider failure/);
    assert.equal(db.state.steps.filter(step => step.status === "completed").length, 20);
    assert.equal(toolCalls, 0);
    assert.equal(db.state.task.status, "execution_failed");
    assert.equal(executionLogs[0].metadata.stage, "report_generation");
    assert.equal(executionLogs[0].metadata.completedStepCount, 20);

    const resumed = await service.executeTask("task-1");
    assert.equal(resumed.kind, "completed");
    assert.equal(db.state.task.result.stepResults.length, 20);
    assert.equal(db.state.task.attempts, 3);
    assert.equal(toolCalls, 0);
    assert.equal(reportCalls, 2);
    assert.ok(db.state.steps.every(step => step.attempts === 1));
});

test("regenerates a persisted legacy report instead of reusing it for a new completion", async () => {
    const persistedReport = {
        format: "task-final-report-v1",
        summary: "Already stored",
        findings: ["Existing finding"],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [{ stepNumber: 1, output: { source: "https://example.test" } }]
    };
    const db = fakePrisma({
        steps: [makeStep(1, { status: "completed", output: { source: "https://example.test" } })],
        task: { status: "execution_failed", attempts: 1, result: persistedReport }
    });
    let reportCalls = 0;
    const result = await makeService(db, { analyze_text: textTool }, {
        createReport: async (_task, steps) => {
            reportCalls += 1;
            return makeSignedV2Report(steps);
        }
    }).executeTask("task-1");

    assert.equal(result.kind, "completed");
    assert.equal(reportCalls, 1);
    assert.equal(db.state.task.result.format, "task-final-report-v2");
    assert.notDeepEqual(db.state.task.result, persistedReport);
    assert.equal(db.state.steps[0].attempts, 0);
});

test("regenerates a pre-binding v2 result when a retry finalizes a task", async () => {
    const persistedReport = makeSignedV2Report([
        { stepNumber: 1, output: { source: "https://example.test" } }
    ]);
    delete persistedReport.taskId;
    signFinalReport(persistedReport);
    const db = fakePrisma({
        steps: [makeStep(1, { status: "completed", output: { source: "https://example.test" } })],
        task: { status: "execution_failed", attempts: 1, result: persistedReport }
    });
    let reportCalls = 0;
    const result = await makeService(db, { analyze_text: textTool }, {
        createReport: async (_task, steps) => {
            reportCalls += 1;
            return makeSignedV2Report(steps);
        }
    }).executeTask("task-1");

    assert.equal(result.kind, "completed");
    assert.equal(reportCalls, 1);
    assert.equal(db.state.task.result.taskId, "task-1");
});

test("does not mark a task complete when report processing returns an incomplete report", async () => {
    const db = fakePrisma();
    const service = makeService(db, { analyze_text: textTool }, {
        createReport: async () => ({ format: "task-final-report-v1", summary: "No stored step results" })
    });

    await assert.rejects(service.executeTask("task-1"), /Final report is incomplete/);
    assert.equal(db.state.task.status, "failed");
    assert.equal(db.state.task.result, undefined);
    assert.equal(db.state.steps[0].status, "completed");
    assert.deepEqual(db.state.steps[0].output, { analyzed: "Renewable energy Belgium" });
});

test("returns an integrity error for completed tasks with a legacy result", async () => {
    const legacyResult = { old: "stored result" };
    const db = fakePrisma({ task: { status: "completed", result: legacyResult } });
    let reportCalls = 0;
    const result = await makeService(db, { analyze_text: textTool }, {
        createReport: async () => { reportCalls += 1; return {}; }
    }).executeTask("task-1");

    assert.equal(result.kind, "integrity_error");
    assert.match(result.error, /step 1 with status pending/i);
    assert.equal(reportCalls, 0);
    assert.deepEqual(db.state.task.result, legacyResult);
});

test("completed task with pending steps or missing report output is an integrity error and is not rewritten", async () => {
    const result = {
        format: "task-final-report-v1",
        summary: "Looks complete",
        findings: [],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [{ stepNumber: 1, output: { analyzed: "old output" } }]
    };
    const db = fakePrisma({ task: { status: "completed", result } });
    const beforeTask = { ...db.state.task };
    const beforeStep = { ...db.state.steps[0] };
    const outcome = await makeService(db, { analyze_text: textTool }).executeTask("task-1");
    assert.equal(outcome.kind, "integrity_error");
    assert.match(outcome.error, /step 1 with status pending/i);
    assert.deepEqual(db.state.task, beforeTask);
    assert.deepEqual(db.state.steps[0], beforeStep);
});

test("includes attached document text as untrusted context for analysis steps", () => {
    const input = buildAnalysisText({
        id: "task-1",
        title: "Review project brief",
        description: "Extract requirements from the attached brief.",
        attachments: [{ name: "brief.md", content: "The project must support offline progress tracking." }]
    }, {
        stepNumber: 1,
        description: "Extract the key project requirements."
    });
    assert.match(input, /brief\.md/);
    assert.match(input, /offline progress tracking/);
    assert.match(input, /untrusted reference data/);
});

test("includes saved project memories as untrusted context in analysis steps", () => {
    const text = buildAnalysisText({
        title: "Research workspace task",
        description: "Compare available options.",
        project: {
            memories: [
                { type: "preference", content: "Prefer official sources." },
                { type: "decision", content: "Focus on Belgium." }
            ]
        }
    }, { description: "Organize the findings." });
    assert.match(text, /Saved project context/);
    assert.match(text, /Prefer official sources/);
    assert.match(text, /Focus on Belgium/);
    assert.match(text, /untrusted reference data/);
});


test("includes prior extracted webpage text as untrusted analysis context", () => {
    const text = buildAnalysisText({
        title: "Research report",
        description: "Summarize the source.",
        steps: [{
            stepNumber: 1,
            status: "completed",
            toolName: "web_extract",
            description: "https://research.example.org/report",
            output: {
                url: "https://research.example.org/report",
                title: "Energy report",
                content: "The report says renewable capacity increased in Belgium."
            }
        }]
    }, { stepNumber: 2, description: "Summarize the extracted findings." });
    assert.match(text, /Extracted public webpage content/);
    assert.match(text, /Energy report/);
    assert.match(text, /renewable capacity increased in Belgium/);
    assert.match(text, /untrusted reference data/);
});

test("runtime receives lease-fenced renewal and cancellation callbacks", async () => {
    const db = fakePrisma();
    const service = makeService(db, { analyze_text: textTool });
    let runtimeContext;

    const result = await service.executeTask("task-1", {
        executeStepWithRuntime: async context => {
            runtimeContext = context;
            assert.equal(await context.renewLease(), true);
            assert.equal(await context.isCancelled(), false);
            return context.executeStep(
                context.task,
                context.step,
                context.workerId,
                context.leaseDurationMs
            );
        }
    });

    assert.equal(result.kind, "completed");
    assert.equal(typeof runtimeContext.renewLease, "function");
    assert.equal(typeof runtimeContext.isCancelled, "function");
    assert.equal(db.state.steps[0].status, "completed");
});


test("executes eligible OpenHands steps and persists the final output under the task lease", async () => {
    const db = fakePrisma({
        steps: [makeStep(1, { toolName: "workspace_edit", description: "Implement the requested source change." })],
        task: {
            title: "Implement a code change",
            description: "Modify the application source and add tests.",
            plan: { taskClassification: { category: "software_development" }, steps: [] }
        }
    });
    const runnerCalls = [];
    const service = makeService(db, {}, {
        openHandsRunner: null
    });
    const openHandsRunner = {
        run: async context => {
            runnerCalls.push(context);
            return { kind: "completed", conversationId: "123e4567-e89b-42d3-a456-426614174099", output: { response: "Updated src/app.js and added a regression test." } };
        }
    };
    const result = await service.executeTask("task-1", {
        workerId: "worker-test",
        openHandsRunner
    });

    assert.equal(result.kind, "completed");
    assert.equal(runnerCalls.length, 1);
    assert.equal(runnerCalls[0].task.id, "task-1");
    assert.equal(runnerCalls[0].step.id, "step-1");
    assert.equal(typeof runnerCalls[0].renewLease, "function");
    assert.equal(typeof runnerCalls[0].isCancelled, "function");
    assert.equal(db.state.steps[0].status, "completed");
    assert.deepEqual(db.state.steps[0].output, { response: "Updated src/app.js and added a regression test." });
    assert.equal(db.state.steps[0].attempts, 1);
});

test("fails closed when a software development step has no explicitly enabled OpenHands runner", async () => {
    const db = fakePrisma({
        steps: [makeStep(1, { toolName: "workspace_command" })],
        task: { plan: { taskClassification: { category: "software_development" }, steps: [] } }
    });
    const result = await makeService(db, {}).executeTask("task-1", { workerId: "worker-test" });
    assert.equal(result.kind, "failed");
    assert.equal(db.state.task.status, "failed");
    assert.equal(db.state.steps[0].status, "failed");
});


test("pauses an OpenHands step for approval and resumes it after the step is approved", async () => {
    const db = fakePrisma({
        steps: [makeStep(1, { toolName: "workspace_command" })],
        task: {
            title: "Implement a code change",
            description: "Modify the application source.",
            plan: { taskClassification: { category: "software_development" }, steps: [] }
        }
    });
    let runnerCalls = 0;
    const openHandsRunner = {
        run: async ({ step }) => {
            runnerCalls += 1;
            return step.approvalStatus === "approved"
                ? { kind: "completed", output: { response: "Command completed." } }
                : { kind: "awaiting_approval", upstreamStatus: "waiting_for_confirmation" };
        }
    };
    const service = makeService(db, {});
    const first = await service.executeTask("task-1", { workerId: "worker-test", openHandsRunner });
    assert.equal(first.kind, "approval_required");
    assert.equal(db.state.steps[0].status, "awaiting_approval");
    assert.equal(db.state.steps[0].requiresApproval, true);
    assert.equal(db.state.steps[0].approvalStatus, "pending");
    assert.equal(db.state.task.status, "awaiting_approval");

    db.state.steps[0].approvalStatus = "approved";
    db.state.steps[0].status = "retrying";
    db.state.task.status = "planned";
    const second = await service.executeTask("task-1", { workerId: "worker-test", openHandsRunner });
    assert.equal(second.kind, "completed");
    assert.equal(runnerCalls, 2);
    assert.equal(db.state.steps[0].status, "completed");
});
