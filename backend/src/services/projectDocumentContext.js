const MAX_PROJECT_DOCUMENT_CONTEXT_CHARS = 6000;
const MAX_PROJECT_DOCUMENTS_IN_CONTEXT = 10;

function clean(value, maxLength) {
    return String(value || "").replace(/[\\u0000-\\u001f\\u007f]/g, " ").trim().slice(0, maxLength);
}

function buildProjectDocumentContext(project, { maxChars = MAX_PROJECT_DOCUMENT_CONTEXT_CHARS, maxDocuments = MAX_PROJECT_DOCUMENTS_IN_CONTEXT } = {}) {
    const limit = Number.isInteger(maxChars) ? Math.max(0, Math.min(MAX_PROJECT_DOCUMENT_CONTEXT_CHARS, maxChars)) : MAX_PROJECT_DOCUMENT_CONTEXT_CHARS;
    const count = Number.isInteger(maxDocuments) ? Math.max(0, Math.min(MAX_PROJECT_DOCUMENTS_IN_CONTEXT, maxDocuments)) : MAX_PROJECT_DOCUMENTS_IN_CONTEXT;
    if (!Array.isArray(project?.documents) || limit === 0 || count === 0) return "";
    const entries = [];
    let remaining = limit;
    for (const document of project.documents.slice(0, count)) {
        const name = clean(document?.name, 160);
        const content = clean(document?.content, Math.min(2500, remaining));
        if (!name || !content || remaining < name.length + 20) continue;
        const entry = `Document: ${name}\n${content}`.slice(0, remaining);
        entries.push(entry);
        remaining -= entry.length + 2;
        if (remaining <= 0) break;
    }
    return entries.join("\n\n").slice(0, limit);
}

module.exports = { buildProjectDocumentContext, MAX_PROJECT_DOCUMENT_CONTEXT_CHARS, MAX_PROJECT_DOCUMENTS_IN_CONTEXT };
