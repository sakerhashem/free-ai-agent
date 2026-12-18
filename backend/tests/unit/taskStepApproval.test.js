const test = require("node:test");
const assert = require("node:assert/strict");
const { createAgentTaskService } = require("../../src/services/agentTaskService");

function makeDb(task, steps) {
    const state = {
        task: { ...task },
        steps: steps.map(step => ({ ...step }))
    };
    const db = {
        state,
        agentTask: {
            findUnique: async ({ where }) => where.id !== state.task.id ? null : ({
                ...state.task,
                steps: state.steps.map(step => ({ ...step })).sort((a, b) => a.stepNumber - b.stepNumber)
            }),
            updateMany: async ({ where, data }) => {
                if (where.id !== state.task.id) return { count: 0 };
                if (where.status?.in && !where.status.in.includes(state.task.status)) return { count: 0 };
                if (where.status && typeof where.status === "string" && state.task.status !== where.status) return { count: 0 };
                if (where.OR && !where.OR.some(condition =>
                    condition.workerId === null ? state.task.workerId === null :
                    condition.leaseExpiresAt === null ? state.task.leaseExpiresAt === null :
                    condition.leaseExpiresAt?.lte ? !state.task.leaseExpiresAt || state.task.leaseExpiresAt <= condition.leaseExpiresAt.lte : false
                )) return { count: 0 };
                Object.assign(state.task, data);
                return { count: 1 };
            }
        },
        agentTaskStep: {
            updateMany: async ({ where, data }) => {
                const step = state.steps.find(item => item.id === where.id && item.taskId === where.taskId);
                if (!step) return { count: 0 };
                if (where.status?.in && !where.status.in.includes(step.status)) return { count: 0 };
                if (where.requiresApproval !== undefined && step.requiresApproval !== where.requiresApproval) return { count: 0 };
                if (where.approvalStatus !== undefined && step.approvalStatus !== where.approvalStatus) return { count: 0 };
                Object.assign(step, data);
                return { count: 1 };
            },
            count: async ({ where }) => state.steps.filter(step =>
                step.taskId === where.taskId &&
                step.requiresApproval === true &&
                step.approvalStatus !== where.approvalStatus.not &&
                step.status !== where.status.not
            ).length
        }
    };
    db.$transaction = async callback => callback(db);
    return db;
}

function task(overrides = {}) {
    return {
        id: "task-1",
        status: "planned",
        requiresApproval: false,
        approvalStatus: "not_required",
        workerId: null,
        leaseExpiresAt: null,
        ...overrides
    };
}

function step(overrides = {}) {
    return {
        id: "step-1",
        taskId: "task-1",
        stepNumber: 1,
        status: "pending",
        requiresApproval: false,
        approvalStatus: "not_required",
        ...overrides
    };
}

test("requires approval for a pending plan step without starting execution", async () => {
    const db = makeDb(task(), [step()]);
    const service = createAgentTaskService({ prismaClient: db });
    const result = await service.requireAgentTaskStepApproval("task-1", 1);

    assert.equal(result.kind, "required");
    assert.equal(result.task.status, "planned");
    assert.equal(result.task.steps[0].requiresApproval, true);
    assert.equal(result.task.steps[0].approvalStatus, "pending");
});

test("approves a paused step and resumes the task only when all approval gates are satisfied", async () => {
    const db = makeDb(
        task({ status: "awaiting_approval" }),
        [
            step({ status: "awaiting_approval", requiresApproval: true, approvalStatus: "pending" }),
            step({ id: "step-2", stepNumber: 2, requiresApproval: true, approvalStatus: "pending" })
        ]
    );
    const service = createAgentTaskService({ prismaClient: db });
    const first = await service.approveAgentTaskStep("task-1", 1);
    assert.equal(first.kind, "approved");
    assert.equal(first.task.status, "awaiting_approval");
    assert.equal(first.task.steps[0].approvalStatus, "approved");
    assert.equal(first.task.steps[0].status, "pending");

    const second = await service.approveAgentTaskStep("task-1", 2);
    assert.equal(second.kind, "approved");
    assert.equal(second.task.status, "planned");
    assert.equal(second.task.steps[1].approvalStatus, "approved");
});

test("does not change step approval while a worker holds an active lease", async () => {
    const db = makeDb(task({
        status: "running",
        workerId: "worker-1",
        leaseExpiresAt: new Date(Date.now() + 60_000)
    }), [step()]);
    const service = createAgentTaskService({ prismaClient: db });
    const result = await service.requireAgentTaskStepApproval("task-1", 1);
    assert.equal(result.kind, "in_progress");
    assert.equal(db.state.steps[0].requiresApproval, false);
});
