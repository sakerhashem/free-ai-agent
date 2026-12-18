const test = require("node:test");
const assert = require("node:assert/strict");
const { createProjectAccessMiddleware, createProjectSessionToken, PROJECT_SESSION_COOKIE } = require("../../src/middleware/projectAccess");

const SECRET = "project-memory-test-secret-with-at-least-32-bytes";

function responseRecorder() {
    return {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
    };
}

test("disables project access when no strong server token is configured", () => {
    const middleware = createProjectAccessMiddleware({ getSecret: () => "" });
    const res = responseRecorder();
    let nextCalled = false;
    middleware.requireProjectAccess({ headers: {} }, res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, "PROJECT_ACCESS_NOT_CONFIGURED");
    assert.equal(nextCalled, false);
});

test("rejects missing and incorrect project tokens", () => {
    const middleware = createProjectAccessMiddleware({ getSecret: () => SECRET });
    for (const authorization of [undefined, "Bearer wrong-token"]) {
        const res = responseRecorder();
        let nextCalled = false;
        middleware.requireProjectAccess({ headers: { authorization } }, res, () => { nextCalled = true; });
        assert.equal(res.statusCode, 401);
        assert.equal(nextCalled, false);
    }
});

test("accepts a matching bearer token", () => {
    const middleware = createProjectAccessMiddleware({ getSecret: () => SECRET });
    const res = responseRecorder();
    let nextCalled = false;
    middleware.requireProjectAccess({ headers: { authorization: `Bearer ${SECRET}` } }, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
});

test("requires a token for project-linked task operations but not legacy tasks", async () => {
    const middleware = createProjectAccessMiddleware({
        getSecret: () => SECRET,
        getTask: async id => id === "linked" ? { id, projectId: "project-1" } : { id, projectId: null }
    });
    let nextCalled = false;
    await middleware.requireProjectTaskAccess({ params: { id: "legacy" }, headers: {} }, responseRecorder(), () => { nextCalled = true; });
    assert.equal(nextCalled, true);

    const res = responseRecorder();
    nextCalled = false;
    await middleware.requireProjectTaskAccess({ params: { id: "linked" }, headers: {} }, res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
});

test("requires a token when creating a task inside a project", () => {
    const middleware = createProjectAccessMiddleware({ getSecret: () => SECRET });
    const res = responseRecorder();
    let nextCalled = false;
    middleware.requireProjectAccessForTaskCreation({ body: { projectId: "project-1" }, headers: {} }, res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
});

test("protects the task list based on a database-wide project-task existence check", async () => {
    const middleware = createProjectAccessMiddleware({
        getSecret: () => SECRET,
        getTasks: async () => [],
        hasProjectTasks: async () => true
    });
    const res = responseRecorder();
    let nextCalled = false;
    await middleware.requireProjectTasksAccess({ headers: {}, query: { status: "completed" } }, res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.code, "PROJECT_ACCESS_REQUIRED");
    assert.equal(nextCalled, false);
});

test("keeps the task list available without a token when no project-linked tasks exist", async () => {
    const middleware = createProjectAccessMiddleware({
        getSecret: () => SECRET,
        hasProjectTasks: async () => false
    });
    let nextCalled = false;
    await middleware.requireProjectTasksAccess({ headers: {} }, responseRecorder(), () => { nextCalled = true; });
    assert.equal(nextCalled, true);
});

test("falls back to the legacy task lookup when no existence check is provided", async () => {
    const middleware = createProjectAccessMiddleware({
        getSecret: () => SECRET,
        getTasks: async () => [{ id: "task-1", projectId: "project-1" }]
    });
    const res = responseRecorder();
    let nextCalled = false;
    await middleware.requireProjectTasksAccess({ headers: {} }, res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
});

test("accepts a valid signed HttpOnly project session cookie", () => {
    const now = Date.now();
    const session = createProjectSessionToken(SECRET, now);
    const middleware = createProjectAccessMiddleware({ getSecret: () => SECRET });
    const req = { headers: { cookie: `${PROJECT_SESSION_COOKIE}=${encodeURIComponent(session)}` } };
    const res = responseRecorder();
    let nextCalled = false;
    middleware.requireProjectAccess(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
});

test("rejects expired or tampered project session cookies", () => {
    const now = Date.now();
    const session = createProjectSessionToken(SECRET, now - 13 * 60 * 60 * 1000);
    const middleware = createProjectAccessMiddleware({ getSecret: () => SECRET });
    const req = { headers: { cookie: `${PROJECT_SESSION_COOKIE}=${encodeURIComponent(session)}` } };
    const res = responseRecorder();
    let nextCalled = false;
    middleware.requireProjectAccess(req, res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
});


test("requires project authorization before assigning an existing task to a project", () => {
    const middleware = createProjectAccessMiddleware({ getSecret: () => SECRET });
    const res = responseRecorder();
    let nextCalled = false;
    middleware.requireProjectAccessForTaskUpdate({ body: { projectId: "project-1" }, headers: {} }, res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
});

test("allows removing a project assignment after existing-task access middleware", () => {
    const middleware = createProjectAccessMiddleware({ getSecret: () => SECRET });
    let nextCalled = false;
    middleware.requireProjectAccessForTaskUpdate({ body: { projectId: null }, headers: {} }, responseRecorder(), () => { nextCalled = true; });
    assert.equal(nextCalled, true);
});

test("does not require project authorization when a task update omits projectId", () => {
    const middleware = createProjectAccessMiddleware({ getSecret: () => SECRET });
    let nextCalled = false;
    middleware.requireProjectAccessForTaskUpdate({ body: { title: "Updated" }, headers: {} }, responseRecorder(), () => { nextCalled = true; });
    assert.equal(nextCalled, true);
});
