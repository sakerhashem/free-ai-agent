
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

const {
    createSecurityMiddleware
} = require("../../src/middleware/security");

async function createTestServer(limiter) {
    const app = express();

    app.use(limiter);

    app.get("/test", (req, res) => {
        res.json({ success: true });
    });

    const server = app.listen(0);

    await new Promise((resolve) => {
        server.once("listening", resolve);
    });

    const address = server.address();

    return {
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((resolve, reject) => {
            server.close((error) => {
                if (error) reject(error);
                else resolve();
            });
        })
    };
}

test("API limiter allows 300 requests and blocks the next", async () => {
    const { apiLimiter } = createSecurityMiddleware();

    const server = await createTestServer(apiLimiter);

    try {
        for (let i = 0; i < 300; i++) {
            const response = await fetch(`${server.url}/test`);
            assert.equal(response.status, 200);
        }

        const response = await fetch(`${server.url}/test`);

        assert.equal(response.status, 429);

        const body = await response.json();

        assert.equal(body.success, false);
        assert.equal(
            body.message,
            "Too many requests. Please try again later."
        );
    } finally {
        await server.close();
    }
});

test("AI limiter allows 20 requests and blocks the next", async () => {
    const { aiLimiter } = createSecurityMiddleware();

    const server = await createTestServer(aiLimiter);

    try {
        for (let i = 0; i < 20; i++) {
            const response = await fetch(`${server.url}/test`);
            assert.equal(response.status, 200);
        }

        const response = await fetch(`${server.url}/test`);

        assert.equal(response.status, 429);

        const body = await response.json();

        assert.equal(body.success, false);
        assert.equal(
            body.message,
            "Too many AI requests. Please try again later."
        );
    } finally {
        await server.close();
    }
});


test("CORS allows the configured frontend origin", async () => {
    const { corsMiddleware } = createSecurityMiddleware();

    const app = express();
    app.use(corsMiddleware);

    app.get("/test", (req, res) => {
        res.json({ success: true });
    });

    const server = app.listen(0);

    await new Promise((resolve) => {
        server.once("listening", resolve);
    });

    try {
        const response = await fetch(
            `http://127.0.0.1:${server.address().port}/test`,
            {
                headers: {
                    Origin: "http://localhost:5173"
                }
            }
        );

        assert.equal(
            response.headers.get("access-control-allow-origin"),
            "http://localhost:5173"
        );
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test("CORS does not allow an unconfigured origin", async () => {
    const { corsMiddleware } = createSecurityMiddleware();

    const app = express();
    app.use(corsMiddleware);

    app.get("/test", (req, res) => {
        res.json({ success: true });
    });

    const server = app.listen(0);

    await new Promise((resolve) => {
        server.once("listening", resolve);
    });

    try {
        const response = await fetch(
            `http://127.0.0.1:${server.address().port}/test`,
            {
                headers: {
                    Origin: "https://malicious-example.com"
                }
            }
        );

        assert.equal(
            response.headers.get("access-control-allow-origin"),
            null
        );
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});


test("JSON body parser rejects requests larger than 1 MB", async () => {
    const { jsonBodyParser } = createSecurityMiddleware();

    const app = express();

    app.use(jsonBodyParser);

    app.post("/test", (req, res) => {
        res.json({ success: true });
    });

    const server = app.listen(0);

    await new Promise((resolve) => {
        server.once("listening", resolve);
    });

    try {
        const largePayload = JSON.stringify({
            data: "a".repeat(1024 * 1024)
        });

        const response = await fetch(
            `http://127.0.0.1:${server.address().port}/test`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: largePayload
            }
        );

        assert.equal(response.status, 413);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});


test("JSON body parser returns a 413 error for oversized requests", async () => {
    const { jsonBodyParser } = createSecurityMiddleware();

    const app = express();

    app.use(jsonBodyParser);

    app.use((err, req, res, next) => {
        if (err.type === "entity.too.large") {
            return res.status(413).json({
                success: false,
                message: "Request body is too large. Maximum size is 1 MB."
            });
        }

        next(err);
    });

    app.post("/test", (req, res) => {
        res.json({ success: true });
    });

    const server = app.listen(0);

    await new Promise((resolve) => {
        server.once("listening", resolve);
    });

    try {
        const payload = JSON.stringify({
            data: "a".repeat(1024 * 1024)
        });

        const response = await fetch(
            `http://127.0.0.1:${server.address().port}/test`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: payload
            }
        );

        assert.equal(response.status, 413);

        const body = await response.json();

        assert.equal(body.success, false);
        assert.equal(
            body.message,
            "Request body is too large. Maximum size is 1 MB."
        );
    } finally {
        await new Promise((resolve) => {
            server.close(resolve);
        });
    }
});


test("Helmet security middleware sets security headers", async () => {
    const { securityHeaders } = createSecurityMiddleware();

    const app = express();

    app.use(securityHeaders);

    app.get("/test", (req, res) => {
        res.json({ success: true });
    });

    const server = app.listen(0);

    await new Promise((resolve) => {
        server.once("listening", resolve);
    });

    try {
        const response = await fetch(
            `http://127.0.0.1:${server.address().port}/test`
        );

        assert.equal(
            response.headers.get("x-content-type-options"),
            "nosniff"
        );

        assert.equal(
            response.headers.get("x-frame-options"),
            "SAMEORIGIN"
        );

        assert.ok(
            response.headers.get("content-security-policy")
        );

        assert.ok(
            response.headers.get("strict-transport-security")
        );

    } finally {
        await new Promise((resolve) => {
            server.close(resolve);
        });
    }
});


test("Operation limiter allows 10 requests and blocks the next", async () => {
    const { operationLimiter } = createSecurityMiddleware();

    const server = await createTestServer(operationLimiter);

    try {
        for (let i = 0; i < 10; i++) {
            const response = await fetch(`${server.url}/test`);
            assert.equal(response.status, 200);
        }

        const response = await fetch(`${server.url}/test`);

        assert.equal(response.status, 429);

        const body = await response.json();

        assert.equal(body.success, false);
        assert.equal(
            body.message,
            "Too many model operations. Please try again later."
        );
    } finally {
        await server.close();
    }
});
