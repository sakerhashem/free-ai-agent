const { createHmac, timingSafeEqual } = require("node:crypto");

const PROJECT_SESSION_COOKIE = "free_ai_project_session";
const PROJECT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function createProjectSessionToken(secret, now = Date.now()) {
    if (typeof secret !== "string" || secret.trim() !== secret || Buffer.byteLength(secret, "utf8") < 32) {
        throw new TypeError("A strong project access token must be configured.");
    }
    const expiresAt = now + PROJECT_SESSION_TTL_MS;
    const signature = createHmac("sha256", secret).update(String(expiresAt)).digest("base64url");
    return `${expiresAt}.${signature}`;
}

function verifyProjectSessionToken(token, secret, now = Date.now()) {
    if (typeof token !== "string" || typeof secret !== "string") return false;
    const [expiresText, signature, extra] = token.split(".");
    if (!expiresText || !signature || extra !== undefined || !/^\d+$/.test(expiresText)) return false;
    const expiresAt = Number(expiresText);
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + PROJECT_SESSION_TTL_MS + 60000) return false;
    const expected = createHmac("sha256", secret).update(expiresText).digest();
    const supplied = Buffer.from(signature, "base64url");
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function readCookie(req, name) {
    const raw = req.headers?.cookie;
    if (typeof raw !== "string") return "";
    for (const part of raw.split(";")) {
        const separator = part.indexOf("=");
        if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
        try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return ""; }
    }
    return "";
}

function createProjectAccessMiddleware({
    getTask = async () => null,
    getTasks = async () => [],
    hasProjectTasks = null,
    getSecret = () => process.env.PROJECT_MEMORY_ACCESS_TOKEN
} = {}) {
    function isAuthorized(req) {
        const configured = getSecret();
        if (typeof configured !== "string" || configured.trim() !== configured || Buffer.byteLength(configured, "utf8") < 32) return false;
        const authorization = typeof req.get === "function" ? req.get("authorization") : req.headers?.authorization;
        const supplied = typeof authorization === "string" && authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
        const expectedBuffer = Buffer.from(configured, "utf8");
        const suppliedBuffer = Buffer.from(supplied, "utf8");
        const bearerValid = suppliedBuffer.length === expectedBuffer.length && timingSafeEqual(suppliedBuffer, expectedBuffer);
        return bearerValid || verifyProjectSessionToken(readCookie(req, PROJECT_SESSION_COOKIE), configured);
    }

    function requireProjectAccess(req, res, next) {
        const configured = getSecret();
        if (typeof configured !== "string" || configured.trim() !== configured || Buffer.byteLength(configured, "utf8") < 32) {
            return res.status(503).json({ success: false, code: "PROJECT_ACCESS_NOT_CONFIGURED", message: "Project access is not configured on this server." });
        }
        if (!isAuthorized(req)) return res.status(401).json({ success: false, code: "PROJECT_ACCESS_REQUIRED", message: "A valid project access session is required." });
        return next();
    }

    async function requireProjectTaskAccess(req, res, next) {
        try {
            const task = await getTask(req.params?.id);
            if (!task || !task.projectId) return next();
            return requireProjectAccess(req, res, next);
        } catch (error) { return next(error); }
    }

    async function requireProjectTasksAccess(req, res, next) {
        try {
            const linkedTasksExist = typeof hasProjectTasks === "function" ? await hasProjectTasks() : (await getTasks()).some(task => task?.projectId);
            if (!linkedTasksExist) return next();
            return requireProjectAccess(req, res, next);
        } catch (error) { return next(error); }
    }

    function requireProjectAccessForTaskCreation(req, res, next) {
        if (!req.body?.projectId) return next();
        return requireProjectAccess(req, res, next);
    }

    function requireProjectAccessForTaskUpdate(req, res, next) {
        if (!Object.prototype.hasOwnProperty.call(req.body || {}, "projectId") || !req.body.projectId) return next();
        return requireProjectAccess(req, res, next);
    }

    return { requireProjectAccess, requireProjectTaskAccess, requireProjectTasksAccess, requireProjectAccessForTaskCreation, requireProjectAccessForTaskUpdate, isAuthorized };
}

module.exports = { createProjectAccessMiddleware, createProjectSessionToken, verifyProjectSessionToken, PROJECT_SESSION_COOKIE, PROJECT_SESSION_TTL_MS };
