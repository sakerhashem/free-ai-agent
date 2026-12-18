const prisma = require("../database/prismaClient");
const { validateTaskAttachment, MAX_ATTACHMENTS, MAX_TOTAL_ATTACHMENT_CHARS } = require("./taskAttachmentService");

function sanitizeTask(task) {
    if (!task || !Array.isArray(task.attachments)) return task;
    return { ...task, attachments: task.attachments.map(item => {
        if (!item || typeof item !== "object") return item;
        const { content, ...metadata } = item;
        return metadata;
    }) };
}

function createProjectTaskDocumentService({ prismaClient = prisma } = {}) {
    async function addProjectDocuments(taskId, documentIds) {
        if (!Array.isArray(documentIds) || documentIds.length < 1 || documentIds.length > MAX_ATTACHMENTS ||
            documentIds.some(id => typeof id !== "string" || !id.trim()) ||
            new Set(documentIds).size !== documentIds.length) {
            throw new TypeError(`Select between 1 and ${MAX_ATTACHMENTS} unique project documents.`);
        }

        return prismaClient.$transaction(async transaction => {
            const task = await transaction.agentTask.findUnique({ where: { id: taskId } });
            if (!task) return { kind: "not_found" };
            if (!task.projectId) return { kind: "project_required" };
            if (!["queued", "planning_failed"].includes(task.status) || task.workerId) {
                return { kind: "locked", task: sanitizeTask(task) };
            }

            const documents = await transaction.agentProjectDocument.findMany({
                where: { id: { in: documentIds }, projectId: task.projectId },
                select: { id: true, name: true, content: true, contentType: true }
            });
            if (documents.length !== documentIds.length) return { kind: "documents_not_found" };

            const attachments = Array.isArray(task.attachments) ? [...task.attachments] : [];
            const alreadyAttached = new Set(attachments.map(item => item?.sourceDocumentId).filter(Boolean));
            const additions = documents
                .filter(document => !alreadyAttached.has(document.id))
                .map(document => ({
                    ...validateTaskAttachment(document),
                    sourceDocumentId: document.id
                }));
            if (attachments.length + additions.length > MAX_ATTACHMENTS) {
                throw new TypeError(`A task can contain at most ${MAX_ATTACHMENTS} attachments.`);
            }
            const totalChars = [...attachments, ...additions]
                .reduce((total, item) => total + (typeof item?.content === "string" ? item.content.length : 0), 0);
            if (totalChars > MAX_TOTAL_ATTACHMENT_CHARS) {
                throw new TypeError("All task attachments together are limited to 50,000 characters.");
            }
            if (!additions.length) return { kind: "already_attached", task: sanitizeTask(task) };
            const updated = await transaction.agentTask.update({
                where: { id: taskId },
                data: { attachments: [...attachments, ...additions] },
                include: { steps: { orderBy: { stepNumber: "asc" } }, project: { select: { id: true, name: true } } }
            });
            const safeAttachments = updated.attachments.map(item => {
                if (!item || typeof item !== "object") return item;
                const { content, ...metadata } = item;
                return metadata;
            });
            return { kind: "attached", task: { ...updated, attachments: safeAttachments }, attachedCount: additions.length };
        });
    }

    return { addProjectDocuments };
}

const defaultService = createProjectTaskDocumentService();
module.exports = { ...defaultService, createProjectTaskDocumentService };
