const { isDeepStrictEqual } = require("node:util");

function hasUsableStepOutput(output, toolName) {
    if (output === null || output === undefined) return false;
    if (typeof output === "string") return output.trim().length > 0;
    if (typeof output === "number") return Number.isFinite(output) && output > 0;
    if (typeof output === "boolean") return false;
    if (Array.isArray(output)) return output.some(item => hasUsableStepOutput(item));
    if (typeof output !== "object") return false;

    if (toolName === "web_search") {
        return Array.isArray(output.results) && output.results.some(result =>
            result && typeof result === "object" &&
            ((typeof result.title === "string" && result.title.trim()) ||
                (typeof result.snippet === "string" && result.snippet.trim()) ||
                (typeof result.url === "string" && result.url.trim()))
        );
    }

    return Object.values(output).some(value => hasUsableStepOutput(value));
}

function hasSubstantiveResearchContent(report, task) {
    const taskText = `${task?.title || ""} ${task?.description || ""}`;
    const isResearchTask = /\b(research|compare|comparison|analy[sz]e|onderzoek|vergelijk|platform|provider)\b/i.test(taskText);
    if (!isResearchTask) return true;
    const substantive = [...(report?.findings || []), ...(report?.comparisons || [])]
        .some(value => typeof value === "string" && value.trim().length >= 18 &&
            value.trim().split(/\s+/).length >= 4 &&
            !/^(?:n\/?a|no findings|no comparisons|insufficient evidence|not available)[.! ]*$/i.test(value.trim()));
    return substantive;
}

function isValidFinalReport(report, steps, task) {
    if (!Array.isArray(steps) || steps.length === 0 ||
        report?.format !== "task-final-report-v1" ||
        typeof report.summary !== "string" || !report.summary.trim() ||
        !Array.isArray(report.stepResults) || report.stepResults.length !== steps.length ||
        !["findings", "comparisons", "conclusions", "missingInformation"].every(field =>
            Array.isArray(report[field]) && report[field].every(item => typeof item === "string")
        ) || !hasSubstantiveResearchContent(report, task)) {
        return false;
    }

    return steps.every((step, index) => {
        const reportStep = report.stepResults[index];
        return step.status === "completed" &&
            hasUsableStepOutput(step.output, step.toolName) &&
            reportStep?.stepNumber === step.stepNumber &&
            hasUsableStepOutput(reportStep.output, step.toolName) &&
            isDeepStrictEqual(reportStep.output, step.output);
    });
}

function getCompletedTaskIntegrityError(task) {
    if (task?.status !== "completed") return null;
    if (!Array.isArray(task.steps) || task.steps.length === 0) {
        return "Completed task has no persisted execution steps.";
    }
    const incompleteStep = task.steps.find(step => step.status !== "completed");
    if (incompleteStep) {
        return `Completed task contains step ${incompleteStep.stepNumber} with status ${incompleteStep.status}.`;
    }
    const missingOutput = task.steps.find(step => !hasUsableStepOutput(step.output, step.toolName));
    if (missingOutput) {
        return `Completed task contains no usable output for step ${missingOutput.stepNumber}.`;
    }
    if (!isValidFinalReport(task.result, task.steps, task)) {
        return "Completed task is missing a valid final report for all executed steps.";
    }
    return null;
}

module.exports = { hasUsableStepOutput, hasSubstantiveResearchContent, isValidFinalReport, getCompletedTaskIntegrityError };
