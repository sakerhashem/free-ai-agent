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
    plan: null,
    steps: []
});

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
            }
        }
    };

    const client = {
        task,
        steps,
        agentTask: {
            findUnique: async () => ({ ...task, steps: [...steps] }),
            updateMany: async ({ where, data }) => {
                const allowed = where.status.in
                    ? where.status.in.includes(task.status)
                    : task.status === where.status;
                if (task.id !== where.id || !allowed) return { count: 0 };
                Object.assign(task, data);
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
});

test("planner prompt derives the exact execution allowlist and requires a tool for every step", () => {
    for (const toolName of ALLOWED_TOOL_NAMES) {
        assert.match(PLANNER_SYSTEM_INSTRUCTION, new RegExp(`\\"${toolName}\\"`));
    }
    assert.match(PLANNER_SYSTEM_INSTRUCTION, /Every returned step must have a valid toolName/);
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
