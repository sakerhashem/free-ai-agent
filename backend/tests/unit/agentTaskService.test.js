const test = require("node:test");
const assert = require("node:assert/strict");
const { createAgentTaskService } = require("../../src/services/agentTaskService");
const { signFinalReport } = require("../../src/services/taskResultValidation");

function makeDb(task, steps = []) {
    const state = { task: { ...task }, steps: steps.map(step => ({ ...step })) };
    const client = {
        state,
        agentTask: {
            findUnique: async () => ({ ...state.task, steps: state.steps.map(step => ({ ...step })) }),
            findMany: async () => [{ ...state.task, steps: state.steps.map(step => ({ ...step })) }],
            updateMany: async ({ where, data }) => {
                if (where.status?.notIn && where.status.notIn.includes(state.task.status)) return { count: 0 };
                Object.assign(state.task, data);
                return { count: 1 };
            }
        },
        agentTaskStep: {
            updateMany: async ({ where, data }) => {
                for (const step of state.steps) {
                    if (step.taskId === where.taskId && where.status.in.includes(step.status)) Object.assign(step, data);
                }
                return { count: 1 };
            }
        }
    };
    client.$transaction = async callback => callback(client);
    return client;
}

test("includes only safe OpenHands lifecycle fields in task detail steps", async () => {
    let query;
    const task = {
        id: "openhands-task",
        status: "running",
        attachments: [],
        steps: [{
            id: "step-1",
            taskId: "openhands-task",
            stepNumber: 1,
            status: "running",
            openHandsExecution: {
                status: "running",
                lastErrorCode: null,
                lastSyncedAt: new Date("2026-12-23T12:00:00.000Z"),
                startedAt: new Date("2026-12-23T11:59:00.000Z"),
                finishedAt: null,
                updatedAt: new Date("2026-12-23T12:00:00.000Z")
            }
        }],
        events: []
    };
    const db = {
        agentTask: {
            findUnique: async args => {
                query = args;
                return task;
            }
        }
    };

    const detail = await createAgentTaskService({ prismaClient: db }).getAgentTask("openhands-task");
    const selection = query.include.steps.include.openHandsExecution.select;
    assert.deepEqual(Object.keys(selection).sort(), [
        "finishedAt", "lastErrorCode", "lastSyncedAt", "startedAt", "status", "updatedAt"
    ]);
    assert.equal(detail.steps[0].openHandsExecution.status, "running");
    assert.equal(Object.hasOwn(detail.steps[0].openHandsExecution, "conversationId"), false);
    assert.equal(Object.hasOwn(detail.steps[0].openHandsExecution, "output"), false);
});

test("presents historical completed tasks with null result as explicitly inconsistent", async () => {
    const db = makeDb({ id: "old", status: "completed", result: null }, [
        { id: "s1", taskId: "old", stepNumber: 1, status: "pending", output: null }
    ]);
    const service = createAgentTaskService({ prismaClient: db });
    const detail = await service.getAgentTask("old");
    const list = await service.getAgentTasks();
    assert.equal(detail.integrity.valid, false);
    assert.equal(detail.integrity.status, "inconsistent");
    assert.match(detail.integrity.error, /status pending/);
    assert.equal(list[0].integrity.valid, false);
    assert.equal(db.state.task.status, "completed");
    assert.equal(db.state.task.result, null);
});

test("returns other tasks when one completed record has an integrity failure", async () => {
    const invalidTask = {
        id: "legacy-invalid",
        status: "completed",
        result: null,
        steps: [{ id: "bad-step", taskId: "legacy-invalid", stepNumber: 1, status: "pending", output: null }]
    };
    const queuedTask = { id: "queued", status: "queued", result: null, steps: [] };
    const warnings = [];
    const db = {
        agentTask: {
            findMany: async () => [invalidTask, queuedTask]
        }
    };
    const service = createAgentTaskService({
        prismaClient: db,
        loggerInstance: { warn: (...args) => warnings.push(args) }
    });

    const tasks = await service.getAgentTasks();
    assert.equal(tasks.length, 2);
    assert.equal(tasks[0].integrity.valid, false);
    assert.match(tasks[0].integrity.error, /step 1 with status pending/i);
    assert.equal(tasks[1].status, "queued");
    assert.equal(tasks[1].integrity, undefined);
    assert.equal(warnings.length, 0);
});

test("keeps historical reports readable but marks unbound reports as unverified", async () => {
    const step = {
        id: "step-1",
        taskId: "task-b",
        stepNumber: 1,
        status: "completed",
        toolName: "analyze_text",
        output: { analysis: "Stored analysis output" }
    };
    const legacyReport = {
        format: "task-final-report-v1",
        summary: "Historical summary",
        findings: ["Historical finding."],
        comparisons: [],
        conclusions: [],
        missingInformation: [],
        stepResults: [{ stepNumber: 1, output: step.output }]
    };
    const db = makeDb({
        id: "task-b",
        status: "completed",
        result: legacyReport
    }, [step]);

    const task = await createAgentTaskService({ prismaClient: db }).getAgentTask("task-b");
    assert.deepEqual(task.result, legacyReport);
    assert.deepEqual(task.integrity, {
        valid: false,
        status: "legacy-unverified",
        error: "Legacy final report is readable but is not bound to this task."
    });
});

test("contains unexpected per-task integrity validation errors and marks that task unverified", async () => {
    let deeplyNested = "usable evidence";
    for (let index = 0; index < 20000; index += 1) deeplyNested = { nested: deeplyNested };
    const invalidTask = {
        id: "deep-result",
        status: "completed",
        result: null,
        steps: [{ id: "deep-step", taskId: "deep-result", stepNumber: 1, status: "completed", toolName: "analyze_text", output: deeplyNested }]
    };
    const queuedTask = { id: "queued", status: "queued", result: null, steps: [] };
    const warnings = [];
    const db = { agentTask: { findMany: async () => [invalidTask, queuedTask] } };
    const service = createAgentTaskService({
        prismaClient: db,
        loggerInstance: { warn: (...args) => warnings.push(args) }
    });

    const tasks = await service.getAgentTasks();
    assert.equal(tasks.length, 2);
    assert.deepEqual(tasks[0].integrity, {
        valid: false,
        status: "inconsistent",
        error: "Completed task integrity could not be verified."
    });
    assert.equal(tasks[1].status, "queued");
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0][1].taskId, "deep-result");
    assert.equal(warnings[0][1].errorName, "RangeError");
});

test("does not let cancellation overwrite a task that completed concurrently", async () => {
    let reads = 0;
    const db = makeDb({ id: "race", status: "running", result: null }, []);
    const originalFind = db.agentTask.findUnique;
    db.agentTask.findUnique = async args => {
        reads += 1;
        if (reads === 2) Object.assign(db.state.task, { status: "completed", result: null });
        return originalFind(args);
    };
    db.agentTask.updateMany = async () => ({ count: 0 });
    const outcome = await createAgentTaskService({ prismaClient: db }).cancelAgentTask("race");
    assert.equal(outcome.kind, "already_finished");
    assert.equal(db.state.task.status, "completed");
});

test("hides attachment contents from task detail and list responses", async () => {
    const db = makeDb({
        id: "task-with-file",
        status: "queued",
        attachments: [{
            id: "file-1",
            name: "brief.txt",
            content: "Private document contents",
            characterCount: 25
        }]
    });
    const service = createAgentTaskService({ prismaClient: db });
    const detail = await service.getAgentTask("task-with-file");
    const list = await service.getAgentTasks();
    assert.deepEqual(detail.attachments, [{ id: "file-1", name: "brief.txt", characterCount: 25 }]);
    assert.deepEqual(list[0].attachments, detail.attachments);
    assert.equal(JSON.stringify(detail).includes("Private document contents"), false);
});

test("creates tasks with an explicit pending human-approval gate", async () => {
    let created;
    const db = {
        agentTask: { create: async ({ data }) => { created = data; return { id: "approval-task", ...data, steps: [] }; } }
    };
    const task = await createAgentTaskService({ prismaClient: db }).createAgentTask({
        description: "Research and prepare a comparison.",
        requiresApproval: true
    });
    assert.equal(created.requiresApproval, true);
    assert.equal(created.approvalStatus, "pending");
    assert.equal(task.approvalStatus, "pending");
});

test("creates an opted-in task with a future scheduled start", async () => {
    let created;
    const now = new Date("2026-12-18T12:00:00.000Z");
    const scheduledAt = "2026-12-18T15:30:00.000Z";
    const db = {
        agentTask: {
            create: async ({ data }) => {
                created = data;
                return { id: "scheduled-task", ...data, steps: [] };
            }
        }
    };
    const task = await createAgentTaskService({
        prismaClient: db,
        now: () => now
    }).createAgentTask({
        description: "Run this research later.",
        autoRun: true,
        scheduledAt
    });
    assert.equal(created.autoRun, true);
    assert.equal(created.nextRunAt.toISOString(), scheduledAt);
    assert.equal(task.nextRunAt.toISOString(), scheduledAt);
});

test("rejects scheduled tasks unless automatic execution is opted in", async () => {
    const db = {
        agentTask: {
            create: async () => { throw new Error("Task must not be created."); }
        }
    };
    await assert.rejects(
        createAgentTaskService({
            prismaClient: db,
            now: () => new Date("2026-12-18T12:00:00.000Z")
        }).createAgentTask({
            description: "Run later.",
            autoRun: false,
            scheduledAt: "2026-12-18T15:30:00.000Z"
        }),
        /Automatic execution must be enabled/
    );
});

test("rejects scheduled start times that are not in the future", async () => {
    const db = {
        agentTask: {
            create: async () => { throw new Error("Task must not be created."); }
        }
    };
    await assert.rejects(
        createAgentTaskService({
            prismaClient: db,
            now: () => new Date("2026-12-18T12:00:00.000Z")
        }).createAgentTask({
            description: "Run later.",
            autoRun: true,
            scheduledAt: "2026-12-18T11:59:00.000Z"
        }),
        /must be in the future/
    );
});

test("approves a task waiting for human approval and returns it to planned", async () => {
    const db = makeDb({
        id: "approval-task",
        status: "awaiting_approval",
        requiresApproval: true,
        approvalStatus: "pending",
        nextRunAt: new Date("2026-01-01T00:00:00.000Z")
    });
    const service = createAgentTaskService({
        prismaClient: db,
        now: () => new Date("2026-12-18T12:00:00.000Z")
    });
    const result = await service.approveAgentTask("approval-task");
    assert.equal(result.kind, "approved");
    assert.equal(result.task.approvalStatus, "approved");
    assert.equal(result.task.status, "planned");
    assert.equal(result.task.workerId, null);
    assert.equal(db.state.task.nextRunAt.toISOString(), "2026-12-18T12:00:00.000Z");
});

test("does not approve tasks that do not require approval", async () => {
    const db = makeDb({
        id: "ordinary-task",
        status: "planned",
        requiresApproval: false,
        approvalStatus: "not_required"
    });
    const result = await createAgentTaskService({ prismaClient: db }).approveAgentTask("ordinary-task");
    assert.equal(result.kind, "not_required");
    assert.equal(db.state.task.approvalStatus, "not_required");
});

test("associates a new task with an existing project", async () => {
    let created;
    const db = {
        agentProject: { findUnique: async ({ where }) => where.id === "project-1" ? { id: "project-1" } : null },
        agentTask: { create: async ({ data, include }) => { created = { data, include }; return { id: "task-1", ...data, steps: [] }; } }
    };
    const task = await createAgentTaskService({ prismaClient: db }).createAgentTask({
        title: "Continue research",
        description: "Use the existing project context.",
        projectId: "project-1"
    });
    assert.equal(task.projectId, "project-1");
    assert.equal(created.data.projectId, "project-1");
    assert.equal(created.include.project.select.name, true);
});

test("rejects a task linked to a missing project", async () => {
    const db = {
        agentProject: { findUnique: async () => null },
        agentTask: { create: async () => { throw new Error("must not create"); } }
    };
    await assert.rejects(
        createAgentTaskService({ prismaClient: db }).createAgentTask({
            description: "Task description",
            projectId: "missing"
        }),
        /Selected project does not exist/
    );
});

test("preserves a future provider retry time when a user retries a failed task", async () => {
    const now = new Date("2026-12-21T14:00:00.000Z");
    const retryAt = new Date("2026-12-21T14:05:00.000Z");
    const state = {
        task: {
            id: "cooldown-task",
            status: "execution_failed",
            attempts: 2,
            nextRunAt: retryAt,
            result: null,
            steps: []
        },
        steps: []
    };
    const db = {
        $transaction: async callback => callback(db),
        agentTask: {
            findUnique: async () => ({ ...state.task, steps: state.steps }),
            update: async ({ data }) => {
                Object.assign(state.task, data);
                return { ...state.task };
            }
        },
        agentTaskStep: {
            updateMany: async () => ({ count: 0 })
        }
    };
    const result = await createAgentTaskService({
        prismaClient: db,
        now: () => now
    }).retryAgentTask("cooldown-task");

    assert.equal(result.kind, "retried");
    assert.equal(state.task.status, "planned");
    assert.equal(state.task.attempts, 0);
    assert.equal(state.task.nextRunAt.toISOString(), retryAt.toISOString());
});
