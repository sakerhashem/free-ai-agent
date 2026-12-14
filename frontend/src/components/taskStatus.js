export function getTaskStatusPresentation(task) {
    if (task?.integrity?.valid === false) {
        return {
            label: "Integrity unverified",
            className: "integrity-unverified",
            warning: "This task cannot be considered reliably completed because its stored results failed integrity validation."
        };
    }

    const status = typeof task?.status === "string" && task.status ? task.status : "unknown";
    return {
        label: status.replaceAll("_", " "),
        className: status,
        warning: null
    };
}
