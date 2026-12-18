const test = require("node:test");
const assert = require("node:assert/strict");
const { createTaskEvent, listTaskEvents } = require("../../src/services/taskEventService");

test("creates a task event with bounded JSON metadata", async () => {
    let captured;
    const client = {
        agentTaskEvent: {
            create: async args => {
                captured = args;
                return { id: "event-1", ...args.data };
            }
        }
    };
    const event = await createTaskEvent("task-1", "task_created", "Task created.", { autoRun: false }, client);
    assert.equal(event.id, "event-1");
    assert.deepEqual(captured.data.metadata, { autoRun: false });
});

test("rejects unsupported event types and oversized metadata", async () => {
    const client = { agentTaskEvent: { create: async () => ({}) } };
    await assert.rejects(() => createTaskEvent("task-1", "secret_export", "Invalid event.", undefined, client), TypeError);
    await assert.rejects(() => createTaskEvent("task-1", "task_created", "Created.", { text: "x".repeat(5000) }, client), /4 KB limit/);
});

test("lists newest task events with a bounded page size", async () => {
    let query;
    const client = { agentTaskEvent: { findMany: async args => { query = args; return []; } } };
    await listTaskEvents("task-1", { limit: 500 }, client);
    assert.equal(query.take, 100);
    assert.deepEqual(query.orderBy, [{ createdAt: "desc" }, { id: "desc" }]);
    assert.equal(query.where.taskId, "task-1");
});
