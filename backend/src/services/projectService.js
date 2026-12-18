const prisma = require("../database/prismaClient");
const { getCompletedTaskIntegrityError, REPORT_FORMAT_V2 } = require("./taskResultValidation");

const MEMORY_TYPES = new Set(["fact", "preference", "decision", "constraint", "note"]);
const MAX_PROJECTS = 100;
const MAX_MEMORIES_PER_PROJECT = 200;

function cleanText(value, label, maxLength, required = true) {
    if (value === undefined || value === null) {
        if (!required) return null;
        throw new TypeError(`${label} is required.`);
    }
    if (typeof value !== "string") throw new TypeError(`${label} must be text.`);
    const clean = value.trim();
    if (required && !clean) throw new TypeError(`${label} is required.`);
    if (clean.length > maxLength) throw new TypeError(`${label} cannot exceed ${maxLength} characters.`);
    return clean || null;
}

function createProjectService({ prismaClient = prisma } = {}) {
    async function createProject({ name, description } = {}) {
        const cleanName = cleanText(name, "Project name", 120);
        const cleanDescription = cleanText(description, "Project description", 4000, false);
        const count = await prismaClient.agentProject.count();
        if (count >= MAX_PROJECTS) throw new TypeError(`A maximum of ${MAX_PROJECTS} projects is supported.`);
        return prismaClient.agentProject.create({
            data: { name: cleanName, description: cleanDescription },
            include: { memories: { orderBy: { createdAt: "desc" }, take: 100 }, _count: { select: { tasks: true } } }
        });
    }

    async function listProjects({ limit = 50 } = {}) {
        const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
        return prismaClient.agentProject.findMany({
            orderBy: { updatedAt: "desc" },
            take: safeLimit,
            include: { _count: { select: { tasks: true, memories: true, documents: true } } }
        });
    }

    async function getProject(id) {
        const project = await prismaClient.agentProject.findUnique({
            where: { id },
            include: {
                memories: { orderBy: { createdAt: "desc" }, take: 100 },
                documents: { orderBy: { createdAt: "desc" }, take: 50, select: { id: true, name: true, contentType: true, size: true, characterCount: true, createdAt: true } },
                tasks: { orderBy: { createdAt: "desc" }, take: 20, select: {
                    id: true, title: true, status: true, createdAt: true, updatedAt: true, result: true,
                    steps: { select: { stepNumber: true, status: true, toolName: true, output: true } }
                } },
                _count: { select: { tasks: true, memories: true, documents: true } }
            }
        });
        if (!project) return null;
        return {
            ...project,
            tasks: project.tasks.map(task => {
                let reportSummary = null;
                if (task.status === "completed" && task.result?.format === REPORT_FORMAT_V2 && task.result?.taskId === task.id) {
                    try {
                        if (getCompletedTaskIntegrityError(task) === null) reportSummary = String(task.result.summary || "").slice(0, 1200);
                    } catch { /* Do not expose a report whose integrity cannot be checked. */ }
                }
                const { result, steps, ...metadata } = task;
                return { ...metadata, reportSummary };
            })
        };
    }

    async function updateProject(id, { name, description } = {}) {
        const existing = await prismaClient.agentProject.findUnique({ where: { id } });
        if (!existing) return { kind: "not_found" };
        const data = {};
        if (name !== undefined) data.name = cleanText(name, "Project name", 120);
        if (description !== undefined) data.description = cleanText(description, "Project description", 4000, false);
        if (Object.keys(data).length === 0) throw new TypeError("At least one project field must be provided.");
        const project = await prismaClient.agentProject.update({ where: { id }, data });
        return { kind: "updated", project };
    }

    async function deleteProject(id) {
        const existing = await prismaClient.agentProject.findUnique({ where: { id } });
        if (!existing) return { kind: "not_found" };
        await prismaClient.agentProject.delete({ where: { id } });
        return { kind: "deleted" };
    }

    async function addProjectMemory(projectId, { type = "note", content } = {}) {
        if (!MEMORY_TYPES.has(type)) throw new TypeError("Memory type must be fact, preference, decision, constraint, or note.");
        const cleanContent = cleanText(content, "Memory content", 4000);
        const project = await prismaClient.agentProject.findUnique({ where: { id: projectId }, select: { id: true } });
        if (!project) return { kind: "not_found" };
        const count = await prismaClient.agentProjectMemory.count({ where: { projectId } });
        if (count >= MAX_MEMORIES_PER_PROJECT) throw new TypeError(`A project can contain at most ${MAX_MEMORIES_PER_PROJECT} memories.`);
        const memory = await prismaClient.agentProjectMemory.create({
            data: { projectId, type, content: cleanContent }
        });
        await prismaClient.agentProject.update({ where: { id: projectId }, data: { updatedAt: new Date() } });
        return { kind: "created", memory };
    }

    async function deleteProjectMemory(projectId, memoryId) {
        const result = await prismaClient.agentProjectMemory.deleteMany({ where: { id: memoryId, projectId } });
        if (result.count !== 1) return { kind: "not_found" };
        await prismaClient.agentProject.update({ where: { id: projectId }, data: { updatedAt: new Date() } });
        return { kind: "deleted" };
    }

    return { createProject, listProjects, getProject, updateProject, deleteProject, addProjectMemory, deleteProjectMemory };
}

const defaultService = createProjectService();
module.exports = { ...defaultService, createProjectService, MEMORY_TYPES, MAX_PROJECTS, MAX_MEMORIES_PER_PROJECT };
