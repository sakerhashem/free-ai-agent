const test = require("node:test");
const assert = require("node:assert/strict");
const { createProjectDocumentService } = require("../../src/services/projectDocumentService");

function fakeDb() {
    const state = { project: { id: "p1" }, documents: [] };
    return {
        state,
        agentProject: {
            findUnique: async () => state.project,
            update: async () => state.project
        },
        agentProjectDocument: {
            findMany: async () => state.documents.map(({ size }) => ({ size })),
            create: async ({ data, select }) => {
                const doc = { id: `d${state.documents.length + 1}`, ...data, createdAt: new Date() };
                state.documents.push(doc);
                return Object.fromEntries(Object.keys(select).map(key => [key, doc[key]]));
            },
            findFirst: async ({ where, select }) => {
                const doc = state.documents.find(item => item.id === where.id && item.projectId === where.projectId);
                return doc ? Object.fromEntries(Object.keys(select).map(key => [key, doc[key]])) : null;
            },
            deleteMany: async ({ where }) => {
                const before = state.documents.length;
                state.documents = state.documents.filter(item => !(item.id === where.id && item.projectId === where.projectId));
                return { count: before - state.documents.length };
            }
        }
    };
}

test("stores an extracted project document and returns metadata without its content", async () => {
    const db = fakeDb();
    const service = createProjectDocumentService({
        prismaClient: db,
        extractDocument: async () => ({ name: "brief.md", content: "Research the requirements.", contentType: "text/markdown" })
    });
    const result = await service.addProjectDocument("p1", { name: "brief.md" });
    assert.equal(result.kind, "created");
    assert.equal(result.document.name, "brief.md");
    assert.equal(Object.hasOwn(result.document, "content"), false);
    assert.equal(db.state.documents[0].content, "Research the requirements.");
    assert.equal((await service.getProjectDocument("another-project", "d1")), null);
});

test("rejects documents for missing projects and only deletes within the project", async () => {
    const db = fakeDb();
    const service = createProjectDocumentService({ prismaClient: db, extractDocument: async () => ({ name: "brief.txt", content: "Text" }) });
    db.agentProject.findUnique = async () => null;
    assert.deepEqual(await service.addProjectDocument("missing", {}), { kind: "not_found" });
    assert.deepEqual(await service.deleteProjectDocument("p1", "missing"), { kind: "not_found" });
});

test("enforces project document count and combined storage limits", async () => {
    const db = fakeDb();
    const service = createProjectDocumentService({ prismaClient: db, extractDocument: async () => ({ name: "brief.txt", content: "x".repeat(20000) }) });
    db.agentProjectDocument.findMany = async () => Array.from({ length: 50 }, () => ({ size: 1 }));
    await assert.rejects(service.addProjectDocument("p1", {}), /at most 50/);
    db.agentProjectDocument.findMany = async () => [{ size: 2 * 1024 * 1024 }];
    await assert.rejects(service.addProjectDocument("p1", {}), /2 MB combined/);
});
