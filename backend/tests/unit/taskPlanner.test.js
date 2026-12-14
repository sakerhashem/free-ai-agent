const test = require("node:test");
const assert = require("node:assert/strict");
const {
    createTaskPlanner,
    ALLOWED_TOOL_NAMES,
    PLANNER_SYSTEM_INSTRUCTION
} = require("../../src/services/taskPlanner");

const taskFixture = () => ({
    id: "task-1",
    title: "Research topic",
    description: "Research the topic and summarize findings.",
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
                    (where.workerId === undefined || task.workerId === where.workerId);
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

test("validates and saves a plan before marking the task planned", async () => {
    const prismaClient = createFakePrisma();
    const planner = createTaskPlanner({
        prismaClient,
        generatePlan: async task => {
            assert.equal(task.id, "task-1");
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
    assert.equal(prismaClient.steps[1].toolName, "analyze_text");
    assert.equal(prismaClient.task.plan.steps.length, 2);
    assert.equal(prismaClient.task.attempts, 0);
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
    assert.match(PLANNER_SYSTEM_INSTRUCTION, /supplied to analysis steps automatically/);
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
