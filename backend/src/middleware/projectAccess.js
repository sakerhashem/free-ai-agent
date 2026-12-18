const { timingSafeEqual } = require("node:crypto");

function createProjectAccessMiddleware({
    getTask = async () => null,
    getTasks = async () => [],
    hasProjectTasks = null,
    getSecret = () => process.env.PROJECT_MEMORY_ACCESS_TOKEN
} = {}) {
    function requireProjectAccess(req, res, next) {
        const configured = getSecret();
        if (typeof configured !== "string" || configured.trim() !== configured || Buffer.byteLength(configured, "utf8") < 32) {
            return res.status(503).json({
                success: false,
                code: "PROJECT_ACCESS_NOT_CONFIGURED",
                message: "Project access is not configured on this server."
            });
        }

        const authorization = typeof req.get === "function"
            ? req.get("authorization")
            : req.headers?.authorization;
        const supplied = typeof authorization === "string" && authorization.startsWith("Bearer ")
            ? authorization.slice(7)
            : "";
        const expectedBuffer = Buffer.from(configured, "utf8");
        const suppliedBuffer = Buffer.from(supplied, "utf8");
        if (
            suppliedBuffer.length !== expectedBuffer.length ||
            !timingSafeEqual(suppliedBuffer, expectedBuffer)
        ) {
            return res.status(401).json({
                success: false,
                code: "PROJECT_ACCESS_REQUIRED",
                message: "A valid project access token is required."
            });
        }
        return next();
    }

    async function requireProjectTaskAccess(req, res, next) {
        try {
            const task = await getTask(req.params?.id);
            if (!task || !task.projectId) return next();
            return requireProjectAccess(req, res, next);
        } catch (error) {
            return next(error);
        }
    }

    async function requireProjectTasksAccess(req, res, next) {
        try {
            // Check the database for any linked task; never infer global access
            // from a bounded or filtered task-list sample.
            const linkedTasksExist = typeof hasProjectTasks === "function"
                ? await hasProjectTasks()
                : (await getTasks()).some(task => task?.projectId);
            if (!linkedTasksExist) return next();
            return requireProjectAccess(req, res, next);
        } catch (error) {
            return next(error);
        }
    }

    function requireProjectAccessForTaskCreation(req, res, next) {
        if (!req.body?.projectId) return next();
        return requireProjectAccess(req, res, next);
    }

    return {
        requireProjectAccess,
        requireProjectTaskAccess,
        requireProjectTasksAccess,
        requireProjectAccessForTaskCreation
    };
}

module.exports = { createProjectAccessMiddleware };
