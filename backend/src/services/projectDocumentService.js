const prisma = require("../database/prismaClient");
const { extractTaskAttachment, MAX_UPLOAD_BYTES } = require("./taskDocumentExtractor");
const { validateTaskAttachment } = require("./taskAttachmentService");

const MAX_PROJECT_DOCUMENTS = 50;
const MAX_PROJECT_DOCUMENT_BYTES = 2 * 1024 * 1024;

function createProjectDocumentService({ prismaClient = prisma, extractDocument = extractTaskAttachment } = {}) {
    async function addProjectDocument(projectId, input) {
        const project = await prismaClient.agentProject.findUnique({ where: { id: projectId }, select: { id: true } });
        if (!project) return { kind: "not_found" };
        const extracted = await extractDocument(input);
        const validated = validateTaskAttachment(extracted);
        const documents = await prismaClient.agentProjectDocument.findMany({
            where: { projectId },
            select: { size: true }
        });
        if (documents.length >= MAX_PROJECT_DOCUMENTS) throw new TypeError(`A project can contain at most ${MAX_PROJECT_DOCUMENTS} documents.`);
        const currentBytes = documents.reduce((total, document) => total + (Number(document.size) || 0), 0);
        if (currentBytes + validated.size > MAX_PROJECT_DOCUMENT_BYTES) {
            throw new TypeError("Project documents exceed the 2 MB combined storage limit.");
        }
        const document = await prismaClient.agentProjectDocument.create({
            data: {
                projectId,
                name: validated.name,
                contentType: validated.contentType,
                content: validated.content,
                size: validated.size,
                characterCount: validated.characterCount
            },
            select: { id: true, projectId: true, name: true, contentType: true, size: true, characterCount: true, createdAt: true }
        });
        await prismaClient.agentProject.update({ where: { id: projectId }, data: { updatedAt: new Date() } });
        return { kind: "created", document };
    }

    async function getProjectDocument(projectId, documentId) {
        return prismaClient.agentProjectDocument.findFirst({
            where: { id: documentId, projectId },
            select: { id: true, projectId: true, name: true, contentType: true, content: true, size: true, characterCount: true, createdAt: true }
        });
    }

    async function deleteProjectDocument(projectId, documentId) {
        const result = await prismaClient.agentProjectDocument.deleteMany({ where: { id: documentId, projectId } });
        if (result.count !== 1) return { kind: "not_found" };
        await prismaClient.agentProject.update({ where: { id: projectId }, data: { updatedAt: new Date() } });
        return { kind: "deleted" };
    }

    return { addProjectDocument, getProjectDocument, deleteProjectDocument };
}

const defaultService = createProjectDocumentService();
module.exports = { ...defaultService, createProjectDocumentService, MAX_PROJECT_DOCUMENTS, MAX_PROJECT_DOCUMENT_CHARS, MAX_UPLOAD_BYTES, MAX_PROJECT_DOCUMENT_BYTES };
