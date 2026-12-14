const test = require("node:test");
const assert = require("node:assert/strict");
const { createAgentTaskService } = require("../../src/services/agentTaskService");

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
