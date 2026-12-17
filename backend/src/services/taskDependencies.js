function normalizeStepDependencies(value, stepNumber) {
    const dependencies = value === undefined ? [] : value;
    if (!Array.isArray(dependencies) || dependencies.some(dependency =>
        !Number.isInteger(dependency) || dependency < 1 || dependency >= stepNumber
    ) || new Set(dependencies).size !== dependencies.length) {
        throw new TypeError(`Planner step ${stepNumber} has invalid dependencies. Dependencies must be unique earlier step numbers.`);
    }
    return [...dependencies];
}

function getStepDependencyError(steps) {
    if (!Array.isArray(steps)) return "Task steps are invalid.";
    const stepNumbers = new Set(steps.map(step => step.stepNumber));
    if (stepNumbers.size !== steps.length || steps.some(step =>
        !Number.isInteger(step.stepNumber) || step.stepNumber < 1
    )) return "Task step numbering is invalid.";

    for (const step of steps) {
        const dependencies = step.dependsOn ?? [];
        if (!Array.isArray(dependencies) || dependencies.some(dependency =>
            !Number.isInteger(dependency) || dependency < 1 ||
            dependency >= step.stepNumber || !stepNumbers.has(dependency)
        ) || new Set(dependencies).size !== dependencies.length) {
            return `Step ${step.stepNumber} has invalid dependencies.`;
        }
    }
    return null;
}

module.exports = { normalizeStepDependencies, getStepDependencyError };
