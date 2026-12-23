const test = require("node:test");
const assert = require("node:assert/strict");
const {
    createTaskPlanner,
    parsePlanResponse,
    ALLOWED_TOOL_NAMES,
    PLANNER_SYSTEM_INSTRUCTION
} = require("../../src/services/taskPlanner");

const taskFixture = () => ({
    id: "task-1",
    title: "Research topic",
    description: "Research the topic and summarize findings.",
    autoRun: true,
    status: "queued",
    attempts: 0,
    maxAttempts: 3,
    workerId: null,
    leaseExpiresAt: null,
    nextRunAt: new Date(Date.now() - 1000),
    plan: null,
    steps: []
});

function matchesWhere(record, where) {
    if (where.OR && !where.OR.some(part => matchesWhere(record, part))) return false;
    for (const [key, condition] of Object.entries(where)) {
        if (key === "OR") continue;
        const value = record[key];
        if (condition && typeof condition === "object" && !(condition instanceof Date)) {
            if (Object.hasOwn(condition, "in") && !condition.in.includes(value)) return false;
            if (Object.hasOwn(condition, "lt") && !(value < condition.lt)) return false;
            if (Object.hasOwn(condition, "gte") && !(value >= condition.gte)) return false;
            if (Object.hasOwn(condition, "lte") && !(value <= condition.lte)) return false;
            if (Object.hasOwn(condition, "not") && value === condition.not) return false;
        } else if (value !== condition) {
            return false;
        }
    }
    return true;
}

function createFakePrisma({ failCreateMany = false } = {}) {
    const task = taskFixture();
    const steps = [];

    const transaction = {
        agentTaskStep: {
            createMany: async ({ data }) => {
                if (failCreateMany) throw new Error("database write failed");
                steps.push(...data);
                return { count: data.length };
            }
        },
        agentTask: {
            update: async ({ data }) => {
                Object.assign(task, data);
                task.steps = [...steps];
                return task;
            },
            updateMany: async ({ where, data }) => {
                const matches = task.id === where.id &&
                    task.status === where.status &&
                    (where.workerId === undefined || task.workerId === where.workerId) &&
                    (where.autoRun === undefined || task.autoRun === where.autoRun);
                if (!matches) return { count: 0 };
                Object.assign(task, data);
                return { count: 1 };
            },
            findUnique: async () => ({ ...task, steps: [...steps] })
        }
    };

    const client = {
        task,
        steps,
        agentTask: {
            findUnique: async () => ({ ...task, steps: [...steps] }),
            updateMany: async ({ where, data }) => {
                if (!matchesWhere(task, where)) return { count: 0 };
                for (const [key, value] of Object.entries(data)) {
                    task[key] = value && typeof value === "object" && Object.hasOwn(value, "increment")
                        ? (task[key] || 0) + value.increment
                        : value;
                }
                return { count: 1 };
            }
        },
        $transaction: async callback => callback(transaction)
    };

    return client;
}

const silentLogger = { info() {}, warn() {}, error() {} };
const validResponse = JSON.stringify({
    steps: [
        { stepNumber: 1, title: "Gather sources", description: "Find reliable sources.", toolName: "web_search" },
        { stepNumber: 2, title: "Summarize", description: "Compare and summarize the findings.", toolName: "analyze_text" }
    ]
});

async function assertPlanRejected(response, errorPattern) {
    const prismaClient = createFakePrisma();
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async () => response,
        loggerInstance: silentLogger
    });

    await assert.rejects(planner.planTask(taskFixture()), errorPattern);
    assert.equal(prismaClient.task.status, "planning_failed");
    assert.notEqual(prismaClient.task.status, "planned");
    assert.equal(prismaClient.steps.length, 0);
}

test("includes attached document text as untrusted reference context for planning", async () => {
    const prismaClient = createFakePrisma();
    prismaClient.task.attachments = [{
        id: "file-1",
        name: "brief.md",
        content: "Compare the three options using the attached requirements."
    }];
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async task => {
            assert.equal(task.attachments[0].name, "brief.md");
            assert.match(task.attachments[0].content, /attached requirements/);
            return validResponse;
        },
        loggerInstance: silentLogger
    });
    const result = await planner.planTask(taskFixture());
    assert.equal(result.kind, "planned");
});

test("parses JSON wrapped in markdown fences or brief model commentary", () => {
    const payload = JSON.stringify({ steps: [{ stepNumber: 1, title: "Gather sources", description: "Find reliable sources.", toolName: "web_search" }] });
    const steps = parsePlanResponse("Here is the requested plan:\n```json\n" + payload + "\n```");
    assert.equal(steps.length, 1);
    assert.equal(steps[0].toolName, "web_search");
});

test("retries once when a model returns malformed planner JSON", async () => {
    const prismaClient = createFakePrisma();
    const calls = [];
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async (_task, options) => {
            calls.push(options);
            return calls.length === 1 ? 'I will create a plan: {"steps": [broken}' : validResponse;
        },
        loggerInstance: silentLogger
    });
    const result = await planner.planTask(taskFixture());
    assert.equal(result.kind, "planned");
    assert.equal(calls.length, 2);
    assert.match(calls[1].correction, /valid JSON/i);
    assert.equal(prismaClient.steps.length, 2);
});
test("validates and saves a plan before marking the task planned", async () => {
    const prismaClient = createFakePrisma();
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async (task, options) => {
            assert.equal(task.id, "task-1");
            assert.equal(options.taskClassification.category, "research");
            return validResponse;
        },
        loggerInstance: silentLogger
    });

    const result = await planner.planTask(taskFixture());

    assert.equal(result.kind, "planned");
    assert.equal(prismaClient.task.status, "planned");
    assert.equal(prismaClient.steps.length, 2);
    assert.equal(prismaClient.steps[0].status, "pending");
    assert.equal(prismaClient.steps[0].toolName, "web_search");
    assert.deepEqual(prismaClient.steps[0].dependsOn, []);
    assert.equal(prismaClient.steps[1].toolName, "analyze_text");
    assert.deepEqual(prismaClient.steps[1].dependsOn, []);
    assert.equal(prismaClient.task.plan.steps.length, 2);
    assert.equal(prismaClient.task.plan.taskClassification.category, "research");
    assert.equal(prismaClient.task.attempts, 0);
});


test("preserves explicit dependencies between plan steps", () => {
    const steps = parsePlanResponse(JSON.stringify({ steps: [
        { stepNumber: 1, title: "Search", description: "Belgian marketplace seller fees", toolName: "web_search", dependsOn: [] },
        { stepNumber: 2, title: "Compare", description: "Compare the gathered fees", toolName: "analyze_text", dependsOn: [1] },
        { stepNumber: 3, title: "Prepare summary", description: "Organize the comparison", toolName: "analyze_text", dependsOn: [1, 2] }
    ] }));

    assert.deepEqual(steps.map(step => step.dependsOn), [[], [1], [1, 2]]);
});

test("rejects forward, self, duplicate, and malformed dependencies", () => {
    const invalidDependencies = [[3], [2], [1, 1], ["1"], null];
    for (const dependsOn of invalidDependencies) {
        assert.throws(() => parsePlanResponse(JSON.stringify({ steps: [
            { stepNumber: 1, title: "First", description: "First step", toolName: "analyze_text" },
            { stepNumber: 2, title: "Second", description: "Second step", toolName: "analyze_text", dependsOn }
        ] })), /invalid dependencies/i);
    }
});

test("accepts a web_search query of exactly 300 characters", () => {
    const query = "q".repeat(300);
    const steps = parsePlanResponse(JSON.stringify({ steps: [
        { stepNumber: 1, title: "Search", description: query, toolName: "web_search" }
    ] }));
    assert.equal(steps[0].description, query);
    assert.equal(steps[0].description.length, 300);
});

test("rejects an overlong web_search query before persisting a plan", async () => {
    await assertPlanRejected(JSON.stringify({ steps: [
        { stepNumber: 1, title: "Search", description: "q".repeat(301), toolName: "web_search" }
    ] }), /invalid web_search query.*300 characters/i);
});

test("retries plan generation once with explicit guidance when a search description is too long", async () => {
    const prismaClient = createFakePrisma();
    const tooLong = JSON.stringify({ steps: [
        { stepNumber: 1, title: "Research", description: "Research this marketplace thoroughly: ".repeat(12), toolName: "web_search" },
        { stepNumber: 2, title: "Analyze", description: "Compare the evidence", toolName: "analyze_text" }
    ] });
    const corrected = JSON.stringify({ steps: [
        { stepNumber: 1, title: "Marketplace fees", description: "Amazon.de seller fees Germany 2026 VAT FBA", toolName: "web_search" },
        { stepNumber: 2, title: "Seller rules", description: "Amazon.de marketplace Germany seller requirements 2026", toolName: "web_search" },
        { stepNumber: 3, title: "Compare findings", description: "Compare fees, seller requirements, dates, and cite sources", toolName: "analyze_text" }
    ] });
    const calls = [];
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async (_task, options) => {
            calls.push(options);
            return calls.length === 1 ? tooLong : corrected;
        },
        loggerInstance: silentLogger
    });

    const result = await planner.planTask({
        ...taskFixture(),
        title: "Research selling on a European marketplace",
        description: "Assess Amazon.de marketplace fees, VAT, seller requirements and fulfillment in Germany for a 2026 launch; compare current reliable sources and prepare analysis."
    });

    assert.equal(result.kind, "planned");
    assert.equal(calls.length, 2);
    assert.match(calls[1].correction, /300 characters/);
    assert.deepEqual(prismaClient.steps.slice(0, 2).map(step => step.description), [
        "Amazon.de seller fees Germany 2026 VAT FBA",
        "Amazon.de marketplace Germany seller requirements 2026"
    ]);
    assert.ok(prismaClient.steps.slice(0, 2).every(step => step.description.length <= 300));
});

test("accepts multiple concise targeted queries for a European marketplace task", () => {
    const steps = parsePlanResponse(JSON.stringify({ steps: [
        { stepNumber: 1, title: "Fees", description: "Amazon.de seller fees Germany 2026 VAT FBA", toolName: "web_search" },
        { stepNumber: 2, title: "Regulations", description: "Germany online marketplace seller VAT rules 2026 official", toolName: "web_search" },
        { stepNumber: 3, title: "Compare", description: "Compare fee and regulatory findings with citations", toolName: "analyze_text" }
    ] }));
    assert.equal(steps.filter(step => step.toolName === "web_search").length, 2);
    assert.ok(steps.filter(step => step.toolName === "web_search").every(step => step.description.length <= 300));
});

test("worker planning claims the task with its lease and clears ownership when saved", async () => {
    const prismaClient = createFakePrisma();
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async () => validResponse,
        loggerInstance: silentLogger
    });

    const result = await planner.planTask(taskFixture(), {
        workerId: "worker-planner",
        leaseDurationMs: 30000
    });

    assert.equal(result.kind, "planned");
    assert.equal(prismaClient.task.status, "planned");
    assert.equal(prismaClient.task.attempts, 0);
    assert.equal(prismaClient.task.workerId, null);
    assert.equal(prismaClient.task.leaseExpiresAt, null);
});

test("worker planner can reclaim a planning task after its lease expires", async () => {
    const task = {
        ...taskFixture(),
        status: "planning",
        attempts: 1,
        workerId: "crashed-worker",
        leaseExpiresAt: new Date(Date.now() - 1000)
    };
    const prismaClient = createFakePrisma();
    Object.assign(prismaClient.task, task);
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async () => validResponse,
        loggerInstance: silentLogger
    });

    const result = await planner.planTask(task, {
        workerId: "replacement-worker",
        leaseDurationMs: 30000
    });

    assert.equal(result.kind, "planned");
    assert.equal(prismaClient.task.attempts, 0);
    assert.equal(prismaClient.task.status, "planned");
    assert.equal(prismaClient.task.workerId, null);
});

test("bounds planning failures separately and does not invoke the planner beyond maxAttempts", async () => {
    const prismaClient = createFakePrisma();
    prismaClient.task.maxAttempts = 2;
    let generationCount = 0;
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async () => {
            generationCount += 1;
            throw new Error("temporary planning provider failure");
        },
        loggerInstance: silentLogger
    });

    await assert.rejects(planner.planTask(taskFixture()), /temporary planning provider failure/);
    assert.equal(prismaClient.task.attempts, 1);
    await assert.rejects(planner.planTask(taskFixture()), /temporary planning provider failure/);
    assert.equal(prismaClient.task.attempts, 2);

    const exhausted = await planner.planTask(taskFixture());
    assert.equal(exhausted.kind, "failed");
    assert.equal(prismaClient.task.status, "failed");
    assert.equal(generationCount, 2);
});

test("successful planning resets the phase counter for a fresh execution retry budget", async () => {
    const prismaClient = createFakePrisma();
    prismaClient.task.attempts = 2;
    prismaClient.task.status = "planning_failed";
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async () => validResponse,
        loggerInstance: silentLogger
    });

    const result = await planner.planTask(taskFixture());

    assert.equal(result.kind, "planned");
    assert.equal(prismaClient.task.attempts, 0);
});

test("planner prompt derives the exact execution allowlist and requires a tool for every step", () => {
    for (const toolName of ALLOWED_TOOL_NAMES) {
        assert.match(PLANNER_SYSTEM_INSTRUCTION, new RegExp(`\\"${toolName}\\"`));
    }
    assert.match(PLANNER_SYSTEM_INSTRUCTION, /Every returned step must have a valid toolName/);
    assert.match(PLANNER_SYSTEM_INSTRUCTION, /concrete, focused search query/);
    assert.match(PLANNER_SYSTEM_INSTRUCTION, /prior search results and extracted page text will be supplied automatically/);
    assert.match(PLANNER_SYSTEM_INSTRUCTION, /return \{\"steps\":\[\]\}/);
});

test("rejects a step with a missing toolName without saving any part of the plan", async () => {
    await assertPlanRejected(JSON.stringify({ steps: [
        { stepNumber: 1, title: "Gather", description: "Find sources", toolName: "web_search" },
        { stepNumber: 2, title: "Summarize", description: "Summarize the sources" }
    ] }), /must specify a toolName/);
});

test("rejects a null toolName without saving any part of the plan", async () => {
    await assertPlanRejected(JSON.stringify({ steps: [
        { stepNumber: 1, title: "Summarize", description: "Summarize the sources", toolName: null }
    ] }), /must specify a toolName/);
});

test("rejects a toolName outside the execution allowlist without saving any part of the plan", async () => {
    await assertPlanRejected(JSON.stringify({ steps: [
        { stepNumber: 1, title: "Research", description: "Find sources", toolName: "browser" }
    ] }), /must specify a toolName/);
});

test("rejects malformed AI output and persists a planning failure", async () => {
    const prismaClient = createFakePrisma();
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async () => "not json",
        loggerInstance: silentLogger
    });

    await assert.rejects(planner.planTask(taskFixture()), /valid JSON/);
    assert.equal(prismaClient.task.status, "planning_failed");
    assert.match(prismaClient.task.error, /valid JSON/);
    assert.equal(prismaClient.steps.length, 0);
});

test("rejects an empty step list and does not mark the task planned", async () => {
    const prismaClient = createFakePrisma();
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async () => JSON.stringify({ steps: [] }),
        loggerInstance: silentLogger
    });

    await assert.rejects(planner.planTask(taskFixture()), /at least one step/);
    assert.equal(prismaClient.task.status, "planning_failed");
    assert.equal(prismaClient.task.plan, null);
});

test("persists a planning failure when the step database write fails", async () => {
    const prismaClient = createFakePrisma({ failCreateMany: true });
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async () => validResponse,
        loggerInstance: silentLogger
    });

    await assert.rejects(planner.planTask(taskFixture()), /database write failed/);
    assert.equal(prismaClient.task.status, "planning_failed");
    assert.notEqual(prismaClient.task.status, "planned");
});

test("prevents concurrent duplicate planning and returns existing plans", async () => {
    const prismaClient = createFakePrisma();
    let generationCount = 0;
    let releaseGeneration;
    const generationGate = new Promise(resolve => { releaseGeneration = resolve; });
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async () => {
            generationCount += 1;
            await generationGate;
            return validResponse;
        },
        loggerInstance: silentLogger
    });

    const first = planner.planTask(taskFixture());
    await new Promise(resolve => setImmediate(resolve));
    const second = await planner.planTask(taskFixture());
    releaseGeneration();
    const firstResult = await first;
    const third = await planner.planTask(taskFixture());

    assert.equal(generationCount, 1);
    assert.equal(second.kind, "in_progress");
    assert.equal(firstResult.kind, "planned");
    assert.equal(third.kind, "already_planned");
});

test("loads saved project memories into planning context without treating them as instructions", async () => {
    const prismaClient = createFakePrisma();
    prismaClient.task.project = {
        id: "project-1",
        name: "Research workspace",
        memories: [
            { type: "preference", content: "Prefer official Belgian sources." },
            { type: "constraint", content: "Compare total seller costs." }
        ]
    };
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async task => {
            assert.equal(task.project.memories.length, 2);
            assert.match(task.project.memories[0].content, /official Belgian sources/);
            return validResponse;
        },
        loggerInstance: silentLogger
    });
    const result = await planner.planTask(taskFixture());
    assert.equal(result.kind, "planned");
});


test("accepts only a single public HTTPS URL for web_extract planner steps", () => {
    const plan = parsePlanResponse(JSON.stringify({ steps: [
        { stepNumber: 1, title: "Read official report", description: " https://example.org/report#summary ", toolName: "web_extract" },
        { stepNumber: 2, title: "Compare evidence", description: "Compare the extracted findings.", toolName: "analyze_text" }
    ] }));
    assert.equal(plan[0].toolName, "web_extract");
    assert.equal(plan[0].description, "https://example.org/report");
    assert.throws(() => parsePlanResponse(JSON.stringify({ steps: [
        { stepNumber: 1, title: "Read private page", description: "http://127.0.0.1/admin", toolName: "web_extract" }
    ] })), /invalid web_extract URL/);
    assert.throws(() => parsePlanResponse(JSON.stringify({ steps: [
        { stepNumber: 1, title: "Read page", description: "Read the whole page and summarize it.", toolName: "web_extract" }
    ] })), /invalid web_extract URL/);
});


test("rejects planner-invented extraction URLs and regenerates a search-first plan", async () => {
    const prismaClient = createFakePrisma();
    const calls = [];
    const invented = JSON.stringify({ steps: [
        { stepNumber: 1, title: "Search fees", description: "Belgian marketplace seller fees", toolName: "web_search" },
        { stepNumber: 2, title: "Extract fee page", description: "https://example.com/seller-fees", toolName: "web_extract", dependsOn: [1] }
    ] });
    const corrected = JSON.stringify({ steps: [
        { stepNumber: 1, title: "Search fees", description: "Belgian marketplace seller fees", toolName: "web_search" },
        { stepNumber: 2, title: "Compare evidence", description: "Compare fees and seller requirements using search results.", toolName: "analyze_text", dependsOn: [1] }
    ] });
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async (_task, options) => {
            calls.push(options);
            return calls.length === 1 ? invented : corrected;
        },
        loggerInstance: silentLogger
    });

    const result = await planner.planTask(taskFixture());
    assert.equal(result.kind, "planned");
    assert.equal(calls.length, 2);
    assert.match(calls[1].correction, /do not use web_extract/i);
    assert.deepEqual(prismaClient.steps.map(step => step.toolName), ["web_search", "analyze_text"]);
});

test("allows web_extract only for an exact HTTPS URL supplied by the user", () => {
    const { validateExtractUrlsAreUserSupplied } = require("../../src/services/taskPlanner");
    const steps = parsePlanResponse(JSON.stringify({ steps: [
        { stepNumber: 1, title: "Read supplied page", description: "https://example.org/fees", toolName: "web_extract" }
    ] }));
    assert.equal(validateExtractUrlsAreUserSupplied(steps, {
        description: "Please review https://example.org/fees."
    }), steps);
    assert.throws(() => validateExtractUrlsAreUserSupplied(steps, taskFixture()), {
        code: "PLANNER_EXTRACT_URL_NOT_USER_SUPPLIED"
    });
});


test("rejects OpenHands workspace tools unless the runtime was explicitly enabled", () => {
    const response = JSON.stringify({
        steps: [{ stepNumber: 1, title: "Edit project", description: "Implement the requested code change.", toolName: "workspace_edit" }]
    });
    assert.throws(() => parsePlanResponse(response), /allowed tools/);
    const enabled = parsePlanResponse(response, { allowOpenHands: true });
    assert.equal(enabled[0].toolName, "workspace_edit");
});

test("planner enables OpenHands steps only for software development tasks with an enabled runner", async () => {
    const prismaClient = createFakePrisma();
    prismaClient.task.title = "Implement a code change";
    prismaClient.task.description = "Modify the application code and add tests.";
    const calls = [];
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async (_task, options) => {
            calls.push(options);
            return JSON.stringify({
                steps: [{ stepNumber: 1, title: "Edit code", description: "Implement the requested source change.", toolName: "workspace_edit" }]
            });
        },
        loggerInstance: silentLogger
    });
    const result = await planner.planTask(taskFixture(), { openHandsEnabled: true });
    assert.equal(result.kind, "planned");
    assert.equal(calls[0].allowOpenHands, true);
    assert.equal(prismaClient.steps[0].toolName, "workspace_edit");
});
