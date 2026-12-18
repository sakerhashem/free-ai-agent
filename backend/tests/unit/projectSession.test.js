const test = require("node:test");
const assert = require("node:assert/strict");
const { createProjectSessionToken, verifyProjectSessionToken, PROJECT_SESSION_TTL_MS } = require("../../src/middleware/projectAccess");

const SECRET = "project-memory-test-secret-with-at-least-32-bytes";

test("creates a signed project session that expires after twelve hours", () => {
    const now = 1_800_000_000_000;
    const token = createProjectSessionToken(SECRET, now);
    assert.equal(verifyProjectSessionToken(token, SECRET, now), true);
    assert.equal(verifyProjectSessionToken(token, SECRET, now + PROJECT_SESSION_TTL_MS), false);
});

test("rejects tampered sessions, wrong secrets and malformed tokens", () => {
    const now = 1_800_000_000_000;
    const token = createProjectSessionToken(SECRET, now);
    assert.equal(verifyProjectSessionToken(token, "another-secret-with-at-least-32-bytes", now), false);
    assert.equal(verifyProjectSessionToken(token.replace(/\\.([A-Za-z0-9_-])/, (_, char) => `.${char === "a" ? "b" : "a"}`), SECRET, now), false);
    assert.equal(verifyProjectSessionToken("not-a-session", SECRET, now), false);
});

test("requires a strong configured secret before creating a session", () => {
    assert.throws(() => createProjectSessionToken("short"), /strong project access token/);
});
