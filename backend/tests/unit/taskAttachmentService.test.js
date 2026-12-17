const test = require("node:test");
const assert = require("node:assert/strict");
const { validateTaskAttachment, createTaskAttachmentService } = require("../../src/services/taskAttachmentService");

test("accepts supported text documents and strips path components", () => {
    const file = validateTaskAttachment({ name: "folder\\notes.md", content: "  Project notes\\r\\nSecond line  ", contentType: "text/markdown" });
    assert.equal(file.name, "notes.md");
    assert.equal(file.content, "Project notes\\nSecond line");
    assert.equal(file.characterCount, file.content.length);
});
test("rejects unsupported, empty and oversized documents", () => {
    assert.throws(() => validateTaskAttachment({ name: "payload.exe", content: "text" }), /Only/);
    assert.throws(() => validateTaskAttachment({ name: "empty.txt", content: "  " }), /readable text/);
    assert.throws(() => validateTaskAttachment({ name: "large.txt", content: "x".repeat(20001) }), /20,000/);
});
test("persists an attachment only while a task is awaiting planning", async () => {
    const state = { id: "task-1", status: "queued", workerId: null, attachments: [] };
    const db = {
        agentTask: {
            findUnique: async () => ({ ...state, attachments: [...state.attachments] }),
            update: async ({ data }) => { Object.assign(state, data); return { ...state, steps: [] }; }
        },
        $transaction: async callback => callback(db)
    };
    const result = await createTaskAttachmentService({ prismaClient: db }).addTaskAttachment("task-1", { name: "brief.txt", content: "Research requirements." });
    assert.equal(result.kind, "attached"); assert.equal(state.attachments.length, 1);
    assert.equal(state.attachments[0].content, "Research requirements.");
});
test("refuses attachments after planning has started", async () => {
    const db = { agentTask: { findUnique: async () => ({ id: "task-1", status: "planned", attachments: [] }) }, $transaction: async callback => callback(db) };
    const result = await createTaskAttachmentService({ prismaClient: db }).addTaskAttachment("task-1", { name: "brief.txt", content: "Text" });
    assert.equal(result.kind, "locked");
});
