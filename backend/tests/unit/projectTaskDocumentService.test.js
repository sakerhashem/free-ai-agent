const test = require("node:test");
const assert = require("node:assert/strict");
const { createProjectTaskDocumentService } = require("../../src/services/projectTaskDocumentService");

function fixture({ status = "queued", projectId = "project-1", documents } = {}) {
    const state = {
        task: { id: "task-1", status, projectId, workerId: null, attachments: [] },
        documents: documents || [{ id: "doc-1", projectId: "project-1", name: "brief.md", content: "Research requirements.", contentType: "text/markdown" }]
    };
    const db = {
        state,
        agentTask: {
            findUnique: async () => ({ ...state.task, attachments: [...state.task.attachments] }),
            update: async ({ data, include }) => {
                Object.assign(state.task, data);
                return { ...state.task, steps: [], project: { id: state.task.projectId, name: "Project" }, ...(include ? {} : {}) };
            }
        },
        agentProjectDocument: {
            findMany: async ({ where }) => state.documents.filter(doc => where.id.in.includes(doc.id) && doc.projectId === where.projectId)
        },
        $transaction: async callback => callback(db)
    };
    return db;
}

test("attaches selected documents from the task's own project without re-uploading", async () => {
    const db = fixture();
    const result = await createProjectTaskDocumentService({ prismaClient: db }).addProjectDocuments("task-1", ["doc-1"]);
    assert.equal(result.kind, "attached");
    assert.equal(result.attachedCount, 1);
    assert.equal(db.state.task.attachments[0].content, "Research requirements.");
    assert.equal(db.state.task.attachments[0].sourceDocumentId, "doc-1");
    assert.equal(Object.hasOwn(result.task.attachments[0], "content"), false);
});

test("rejects documents from another project and refuses unlinked tasks", async () => {
    const db = fixture({ documents: [{ id: "doc-foreign", projectId: "other", name: "brief.md", content: "Text" }] });
    const service = createProjectTaskDocumentService({ prismaClient: db });
    assert.equal((await service.addProjectDocuments("task-1", ["doc-foreign"])).kind, "documents_not_found");
    db.state.task.projectId = null;
    assert.equal((await service.addProjectDocuments("task-1", ["doc-1"])).kind, "project_required");
});

test("does not allow adding documents after planning or while a worker owns the task", async () => {
    const db = fixture({ status: "planned" });
    const service = createProjectTaskDocumentService({ prismaClient: db });
    assert.equal((await service.addProjectDocuments("task-1", ["doc-1"])).kind, "locked");
    db.state.task.status = "queued";
    db.state.task.workerId = "worker-1";
    assert.equal((await service.addProjectDocuments("task-1", ["doc-1"])).kind, "locked");
});

test("validates selection and enforces task attachment limits", async () => {
    const db = fixture({ documents: Array.from({ length: 6 }, (_, index) => ({
        id: `doc-${index}`, projectId: "project-1", name: `file-${index}.txt`, content: "x", contentType: "text/plain"
    })) });
    const service = createProjectTaskDocumentService({ prismaClient: db });
    await assert.rejects(service.addProjectDocuments("task-1", []), /Select between/);
    await assert.rejects(service.addProjectDocuments("task-1", ["doc-0", "doc-1", "doc-2", "doc-3", "doc-4", "doc-5"]), /Select between/);
});
