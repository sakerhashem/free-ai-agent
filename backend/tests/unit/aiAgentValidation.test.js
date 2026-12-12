
const test = require("node:test");
const assert = require("node:assert/strict");

const validateAgentMessages = require("../../src/services/validateAgentMessages");

test("accepts valid conversation messages", () => {
    assert.equal(
        validateAgentMessages([
            { role: "user", content: "Hello" },
            { role: "assistant", content: "Hi" }
        ]),
        true
    );
});

test("rejects empty or invalid conversations", () => {
    assert.throws(() => validateAgentMessages([]));
    assert.throws(() => validateAgentMessages(null));
    assert.throws(() => validateAgentMessages("Hello"));
});

test("accepts exactly 50 messages", () => {
    const messages = Array.from({ length: 50 }, () => ({
        role: "user",
        content: "Hello"
    }));

    assert.equal(validateAgentMessages(messages), true);
});

test("rejects more than 50 messages", () => {
    const messages = Array.from({ length: 51 }, () => ({
        role: "user",
        content: "Hello"
    }));

    assert.throws(
        () => validateAgentMessages(messages),
        /50 messages/
    );
});

test("rejects invalid roles", () => {
    assert.throws(
        () => validateAgentMessages([
            { role: "system", content: "Hello" }
        ])
    );
});

test("rejects empty or non-string content", () => {
    assert.throws(
        () => validateAgentMessages([
            { role: "user", content: "" }
        ])
    );

    assert.throws(
        () => validateAgentMessages([
            { role: "user", content: "   " }
        ])
    );

    assert.throws(
        () => validateAgentMessages([
            { role: "user", content: 123 }
        ])
    );
});

test("accepts exactly 10000 characters", () => {
    assert.equal(
        validateAgentMessages([
            { role: "user", content: "a".repeat(10000) }
        ]),
        true
    );
});

test("rejects content longer than 10000 characters", () => {
    assert.throws(
        () => validateAgentMessages([
            { role: "user", content: "a".repeat(10001) }
        ])
    );
});
