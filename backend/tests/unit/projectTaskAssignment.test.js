const test = require("node:test");
const assert = require("node:assert/strict");
const { createAgentTaskService } = require("../../src/services/agentTaskService");

function createDb(task, projectIds = ["project-1"]) {
    const state = { task: { ...task }, steps: [] };
    const db = {
        agentTask: {
            findUnique: async () => ({ ...state.task, steps: state.steps }),
            update: async ({ data }) => {
                Object.assign(state.task, data);
                return { ...state.task, steps: state.steps };
            }
        },
        agentTaskStep: { deleteMany: async () => ({ count: 0 }) },
        agentProject: {
            findUnique: async ({ where }) => projectIds.includes(where.id) ? { id: where.id, name: "Project" } : null
        }
    };
    db.$transaction = async callback => callback(db);
    return { db, state };
}

test("assigns an existing task to a project workspace", async () => {
    const { db, state } = createDb({ id: "task-1", title: "Research", description: "Research this", priority: 2, status: "queued", projectId: null });
    const service = createAgentTaskService({ prismaClient: db });
    const result = await service.updateAgentTask("task-1", { projectId: "project-1" });
    assert.equal(result.kind, "updated");
    assert.equal(state.task.projectId, "project-1");
});

test("detaches a task from its project when projectId is explicitly null", async () => {
    const { db, state } = createDb({ id: "task-1", title: "Research", description: "Research this", priority: 2, status: "queued", projectId: "project-1" });
    const service = createAgentTaskService({ prismaClient: db });
    const result = await service.updateAgentTask("task-1", { projectId: null });
    assert.equal(result.kind, "updated");
    assert.equal(state.task.projectId, null);
});

test("rejects assignment to an unknown project without changing the task", async () => {
    const { db, state } = createDb({ id: "task-1", title: "Research", description: "Research this", priority: 2, status: "queued", projectId: null }, []);
    const service = createAgentTaskService({ prismaClient: db });
    await assert.rejects(() => service.updateAgentTask("task-1", { projectId: "missing" }), /Selected project does not exist/);
    assert.equal(state.task.projectId, null);
});

test("does not allow project reassignment while a task has an active lease", async () => {
    const { db, state } = createDb({ id: "task-1", title: "Research", description: "Research this", priority: 2, status: "queued", projectId: null, workerId: "worker-1", leaseExpiresAt: new Date(Date.now() + 60000) });
    const service = createAgentTaskService({ prismaClient: db });
    const result = await service.updateAgentTask("task-1", { projectId: "project-1" });
    assert.equal(result.kind, "in_progress");
    assert.equal(state.task.projectId, null);
});
