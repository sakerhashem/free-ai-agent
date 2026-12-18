const { randomUUID } = require("node:crypto");
const prisma = require("../database/prismaClient");
const { extractTaskAttachment } = require("./taskDocumentExtractor");
const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_CHARS = 20000;
const MAX_TOTAL_ATTACHMENT_CHARS = 50000;
const ALLOWED_EXTENSIONS = new Set([".txt", ".md", ".csv", ".json", ".pdf", ".docx", ".xlsx", ".jpg", ".jpeg", ".png", ".webp"]);

function validateTaskAttachment({ name, content, contentType } = {}) {
    if (typeof name !== "string" || !name.trim() || name.length > 180) throw new TypeError("Attachment name must contain 1 to 180 characters.");
    const cleanName = name.trim().replace(/\\/g, "/").split("/").pop();
    const extension = cleanName.includes(".") ? cleanName.slice(cleanName.lastIndexOf(".")).toLowerCase() : "";
    if (!ALLOWED_EXTENSIONS.has(extension)) throw new TypeError("Only TXT, Markdown, CSV, JSON, PDF, DOCX, XLSX, JPG, PNG and WebP files are supported.");
    if (typeof content !== "string" || !content.trim()) throw new TypeError("Attachment must contain readable text.");
    if (content.length > MAX_ATTACHMENT_CHARS) throw new TypeError("Each attachment is limited to 20,000 characters.");
    if (content.includes("\u0000")) throw new TypeError("Attachment contains binary or invalid text data.");
    const normalizedContent = content.replace(/\r\n?/g, "\n").trim();
    if (!normalizedContent) throw new TypeError("Attachment must contain readable text.");
    return {
        id: randomUUID(), name: cleanName,
        contentType: typeof contentType === "string" ? contentType.slice(0, 100) : "text/plain",
        size: Buffer.byteLength(normalizedContent, "utf8"),
        characterCount: normalizedContent.length,
        content: normalizedContent,
        createdAt: new Date().toISOString()
    };
}

function createTaskAttachmentService({ prismaClient = prisma } = {}) {
    async function addTaskAttachment(taskId, input) {
        const extracted = await extractTaskAttachment(input);
        const attachment = validateTaskAttachment(extracted);
        return prismaClient.$transaction(async transaction => {
            const task = await transaction.agentTask.findUnique({ where: { id: taskId } });
            if (!task) return { kind: "not_found" };
            if (!["queued", "planning_failed"].includes(task.status) || task.workerId) return { kind: "locked", task: { ...task, attachments: (Array.isArray(task.attachments) ? task.attachments : []).map(file => { if (!file || typeof file !== "object") return file; const { content, ...metadata } = file; return metadata; }) } };
            const attachments = Array.isArray(task.attachments) ? task.attachments : [];
            if (attachments.length >= MAX_ATTACHMENTS) throw new TypeError(`A task can contain at most ${MAX_ATTACHMENTS} attachments.`);
            const totalChars = attachments.reduce((total, item) => total + (typeof item?.content === "string" ? item.content.length : 0), 0);
            if (totalChars + attachment.content.length > MAX_TOTAL_ATTACHMENT_CHARS) throw new TypeError("All task attachments together are limited to 50,000 characters.");
            const updated = await transaction.agentTask.update({
                where: { id: taskId },
                data: { attachments: [...attachments, attachment] },
                include: { steps: { orderBy: { stepNumber: "asc" } } }
            });
            const { content, ...metadata } = attachment;
            return { kind: "attached", task: { ...updated, attachments: [...attachments.map(file => { if (!file || typeof file !== "object") return file; const { content, ...itemMetadata } = file; return itemMetadata; }), metadata] }, attachment: metadata };
        });
    }
    return { addTaskAttachment };
}
const defaultService = createTaskAttachmentService();
module.exports = { ...defaultService, createTaskAttachmentService, validateTaskAttachment, MAX_ATTACHMENTS, MAX_ATTACHMENT_CHARS, MAX_TOTAL_ATTACHMENT_CHARS };
