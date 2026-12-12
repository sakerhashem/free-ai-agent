
const test = require("node:test");
const assert = require("node:assert/strict");

const { createLogger } = require("../../src/services/logger");

function createTestSink() {
    const output = [];

    return {
        output,
        debug: message => output.push(message),
        info: message => output.push(message),
        warn: message => output.push(message),
        error: message => output.push(message)
    };
}

test("writes structured JSON logs", () => {
    const sink = createTestSink();
    const logger = createLogger({ level: "info", sink });

    logger.info("Application started", { port: 5000 });

    const entry = JSON.parse(sink.output[0]);

    assert.equal(entry.level, "info");
    assert.equal(entry.message, "Application started");
    assert.equal(entry.port, 5000);
    assert.ok(entry.timestamp);
});

test("filters messages below configured log level", () => {
    const sink = createTestSink();
    const logger = createLogger({ level: "warn", sink });

    logger.debug("Debug message");
    logger.info("Info message");
    logger.warn("Warning message");

    assert.equal(sink.output.length, 1);
    assert.equal(JSON.parse(sink.output[0]).level, "warn");
});

test("redacts sensitive metadata fields", () => {
    const sink = createTestSink();
    const logger = createLogger({ level: "debug", sink });

    logger.info("Provider configured", {
        provider: "Gemini",
        apiKey: "test-secret-key",
        authorization: "Bearer secret-token",
        nested: {
            password: "my-password"
        }
    });

    const entry = JSON.parse(sink.output[0]);

    assert.equal(entry.provider, "Gemini");
    assert.equal(entry.apiKey, "[REDACTED]");
    assert.equal(entry.authorization, "[REDACTED]");
    assert.equal(entry.nested.password, "[REDACTED]");
});

test("sanitizes bearer tokens in messages", () => {
    const sink = createTestSink();
    const logger = createLogger({ level: "debug", sink });

    logger.error("Request failed with Bearer secret-token");

    const entry = JSON.parse(sink.output[0]);

    assert.equal(
        entry.message,
        "Request failed with Bearer [REDACTED]"
    );
});

test("serializes errors without exposing response bodies", () => {
    const sink = createTestSink();
    const logger = createLogger({ level: "debug", sink });

    const error = new Error("Provider request failed");
    error.code = "ECONNABORTED";
    error.status = 429;
    error.provider = "Groq";
    error.response = {
        status: 429,
        data: {
            apiKey: "must-not-appear"
        }
    };

    logger.error("Provider error", { error });

    const entry = JSON.parse(sink.output[0]);

    assert.equal(entry.error.code, "ECONNABORTED");
    assert.equal(entry.error.status, 429);
    assert.equal(entry.error.provider, "Groq");
    assert.equal(entry.error.response, undefined);
});
