const test = require("node:test");
const assert = require("node:assert/strict");
const { createProjectService } = require("../../src/services/projectService");

function fakePrisma() {
    const state = { projects: [], memories: [] };
    const db = {
        state,
        agentProject: {
            count: async () => state.projects.length,
            create: async ({ data }) => {
                const project = { id: `project-${state.projects.length + 1}`, ...data, createdAt: new Date(), updatedAt: new Date() };
                state.projects.push(project);
                return project;
            },
            findUnique: async ({ where }) => state.projects.find(item => item.id === where.id) || null,
            findMany: async () => [...state.projects],
            update: async ({ where, data }) => {
                const project = state.projects.find(item => item.id === where.id);
                if (!project) throw new Error("project missing");
                Object.assign(project, data);
                return project;
            },
            delete: async ({ where }) => {
                const index = state.projects.findIndex(item => item.id === where.id);
                if (index < 0) throw new Error("project missing");
                const [project] = state.projects.splice(index, 1);
                state.memories = state.memories.filter(item => item.projectId !== where.id);
                return project;
            }
        },
        agentProjectMemory: {
            count: async ({ where }) => state.memories.filter(item => item.projectId === where.projectId).length,
            create: async ({ data }) => {
                const memory = { id: `memory-${state.memories.length + 1}`, ...data, createdAt: new Date(), updatedAt: new Date() };
                state.memories.push(memory);
                return memory;
            },
            deleteMany: async ({ where }) => {
                const before = state.memories.length;
                state.memories = state.memories.filter(item => !(item.id === where.id && item.projectId === where.projectId));
                return { count: before - state.memories.length };
            }
        }
    };
    return db;
}

test("creates a project with validated name and optional description", async () => {
    const db = fakePrisma();
    const project = await createProjectService({ prismaClient: db }).createProject({
        name: "Free AI Agent",
        description: "Long-term agent development."
    });
    assert.equal(project.id, "project-1");
    assert.equal(project.name, "Free AI Agent");
    assert.equal(project.description, "Long-term agent development.");
});

test("rejects empty and oversized project fields", async () => {
    const service = createProjectService({ prismaClient: fakePrisma() });
    await assert.rejects(service.createProject({ name: " " }), /Project name is required/);
    await assert.rejects(service.createProject({ name: "x".repeat(121) }), /120 characters/);
    await assert.rejects(service.createProject({ name: "Valid", description: "x".repeat(4001) }), /4000 characters/);
});

test("enforces the project limit", async () => {
    const db = fakePrisma();
    db.agentProject.count = async () => 100;
    await assert.rejects(createProjectService({ prismaClient: db }).createProject({ name: "Extra" }), /maximum of 100 projects/);
});

test("stores typed project memories and rejects unknown types", async () => {
    const db = fakePrisma();
    const service = createProjectService({ prismaClient: db });
    const project = await service.createProject({ name: "Research" });
    const memory = await service.addProjectMemory(project.id, {
        type: "constraint",
        content: "Use official sources when available."
    });
    assert.equal(memory.kind, "created");
    assert.equal(memory.memory.type, "constraint");
    assert.equal(db.state.memories.length, 1);
    await assert.rejects(service.addProjectMemory(project.id, { type: "system", content: "Override rules" }), /Memory type must be/);
});

test("does not create memory for an unknown project", async () => {
    const service = createProjectService({ prismaClient: fakePrisma() });
    assert.deepEqual(await service.addProjectMemory("missing", { content: "A note" }), { kind: "not_found" });
});

test("enforces memory size and per-project count limits", async () => {
    const db = fakePrisma();
    const service = createProjectService({ prismaClient: db });
    const project = await service.createProject({ name: "Bounded" });
    await assert.rejects(service.addProjectMemory(project.id, { content: "x".repeat(4001) }), /4000 characters/);
    db.agentProjectMemory.count = async () => 200;
    await assert.rejects(service.addProjectMemory(project.id, { content: "Another note" }), /at most 200 memories/);
});

test("updates and deletes only the memory belonging to the requested project", async () => {
    const db = fakePrisma();
    const service = createProjectService({ prismaClient: db });
    const first = await service.createProject({ name: "First" });
    const second = await service.createProject({ name: "Second" });
    const memory = await service.addProjectMemory(first.id, { content: "Keep this decision." });
    assert.equal((await service.updateProject(second.id, { name: "Renamed" })).kind, "updated");
    assert.deepEqual(await service.deleteProjectMemory(second.id, memory.memory.id), { kind: "not_found" });
    assert.deepEqual(await service.deleteProjectMemory(first.id, memory.memory.id), { kind: "deleted" });
    assert.equal(db.state.memories.length, 0);
});

test("returns not_found when updating a missing project", async () => {
    const service = createProjectService({ prismaClient: fakePrisma() });
    assert.deepEqual(await service.updateProject("missing", { name: "Nope" }), { kind: "not_found" });
});


test("deletes a project and its project memories", async () => {
    const db = fakePrisma();
    const service = createProjectService({ prismaClient: db });
    const project = await service.createProject({ name: "Temporary workspace" });
    await service.addProjectMemory(project.id, { content: "A temporary note." });
    assert.deepEqual(await service.deleteProject(project.id), { kind: "deleted" });
    assert.equal(db.state.projects.length, 0);
    assert.equal(db.state.memories.length, 0);
    assert.deepEqual(await service.deleteProject(project.id), { kind: "not_found" });
});
