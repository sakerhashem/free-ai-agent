export function getTaskStatusPresentation(task) {
    if (task?.integrity?.valid === false) {
        const legacyUnverified = task.integrity.status === "legacy-unverified";
        return {
            label: "Integrity unverified",
            className: "integrity-unverified",
            warning: legacyUnverified
                ? "This historical report is shown for compatibility, but it has no task-bound signature and cannot be verified as belonging to this task."
                : "This task cannot be considered reliably completed because its stored results failed integrity validation."
        };
    }

    const status = typeof task?.status === "string" && task.status ? task.status : "unknown";
    return {
        label: status.replaceAll("_", " "),
        className: status,
        warning: null
    };
}
