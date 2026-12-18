const test = require("node:test");
const assert = require("node:assert/strict");
const { createAgentTaskService } = require("../../src/services/agentTaskService");

function createDb() {
    const created = [];
    return {
        created,
        agentProject: { findUnique: async ({ where }) => ({ id: where.id }) },
        agentTask: {
            create: async ({ data }) => { created.push(data); return { id: "task-1", ...data, steps: [] }; }
        }
    };
}

test("new tasks default to manual execution unless automatic execution is explicitly enabled", async () => {
    const db = createDb();
    const service = createAgentTaskService({ prismaClient: db });
    const manual = await service.createAgentTask({ description: "Review this document" });
    const automatic = await service.createAgentTask({ description: "Research this topic", autoRun: true });
    assert.equal(manual.autoRun, false);
    assert.equal(automatic.autoRun, true);
    assert.equal(db.created.length, 2);
});

test("task creation rejects non-boolean automatic execution preferences", async () => {
    const service = createAgentTaskService({ prismaClient: createDb() });
    await assert.rejects(service.createAgentTask({ description: "Research this topic", autoRun: "true" }), /must be a boolean/);
});
