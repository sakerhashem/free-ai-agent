const { getCompletedTaskIntegrityError, REPORT_FORMAT_V2 } = require("./taskResultValidation");

const DEFAULT_REPORT_LIMIT = 3;
const DEFAULT_CONTEXT_CHARS = 4200;
const MAX_CONTEXT_CHARS = 6000;

function cleanText(value, limit) {
    if (typeof value !== "string") return "";
    return value.replace(/[\\u0000-\\u001f\\u007f]/g, " ").replace(/\\s+/g, " ").trim().slice(0, limit);
}

function buildProjectReportContext(project, {
    excludeTaskId = null,
    maxReports = DEFAULT_REPORT_LIMIT,
    maxChars = DEFAULT_CONTEXT_CHARS
} = {}) {
    const reportLimit = Number.isInteger(maxReports) ? Math.max(0, Math.min(5, maxReports)) : DEFAULT_REPORT_LIMIT;
    const characterLimit = Number.isInteger(maxChars) ? Math.max(0, Math.min(MAX_CONTEXT_CHARS, maxChars)) : DEFAULT_CONTEXT_CHARS;
    if (!project || !Array.isArray(project.tasks) || reportLimit === 0 || characterLimit === 0) return "";

    const reports = project.tasks
        .filter(task => task && task.id !== excludeTaskId && task.status === "completed" &&
            task.result?.format === REPORT_FORMAT_V2 && task.result?.taskId === task.id)
        .filter(task => {
            try {
                return getCompletedTaskIntegrityError(task) === null;
            } catch {
                return false;
            }
        })
        .slice(0, reportLimit);

    const entries = [];
    let remaining = characterLimit;
    for (const task of reports) {
        const report = task.result;
        const sections = [
            cleanText(report.summary, 500),
            ...[...(report.findings || []), ...(report.comparisons || []), ...(report.conclusions || [])]
                .slice(0, 6).map(item => cleanText(item, 220))
        ].filter(Boolean);
        if (!sections.length) continue;
        const heading = `Prior task: ${cleanText(task.title, 120)}\\n`;
        const body = sections.join("\\n- ");
        const entry = `${heading}- ${body}`;
        if (remaining <= heading.length + 20) break;
        const bounded = entry.slice(0, remaining);
        entries.push(bounded);
        remaining -= bounded.length + 2;
    }
    return entries.join("\\n\\n").slice(0, characterLimit);
}

module.exports = { buildProjectReportContext, DEFAULT_REPORT_LIMIT, DEFAULT_CONTEXT_CHARS, MAX_CONTEXT_CHARS };
