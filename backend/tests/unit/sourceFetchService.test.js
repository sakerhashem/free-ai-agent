
const test = require("node:test");
const assert = require("node:assert/strict");

const {
    isPublicIpv4,
    validateFetchUrl,
    resolvePublicIpv4,
    extractText,
    fetchSourceEvidence
} = require("../../src/services/sourceFetchService");

test("accepts public IPv4 addresses", () => {
    assert.equal(isPublicIpv4("1.1.1.1"), true);
    assert.equal(isPublicIpv4("8.8.8.8"), true);
});

test("rejects private and reserved IPv4 addresses", () => {
    const blocked = [
        "0.0.0.0",
        "10.0.0.1",
        "100.64.0.1",
        "127.0.0.1",
        "169.254.1.1",
        "172.16.0.1",
        "192.168.1.1",
        "192.0.2.1",
        "198.18.0.1",
        "198.51.100.1",
        "203.0.113.1",
        "224.0.0.1",
        "240.0.0.1"
    ];

    for (const address of blocked) {
        assert.equal(isPublicIpv4(address), false, address);
    }
});

test("validates HTTP and HTTPS source URLs", () => {
    assert.equal(
        validateFetchUrl("https://example.com/article").hostname,
        "example.com"
    );

    assert.equal(
        validateFetchUrl("http://example.com/article").protocol,
        "http:"
    );
});

test("rejects unsafe source URL schemes and credentials", () => {
    assert.throws(() => validateFetchUrl("file:///etc/passwd"));
    assert.throws(() => validateFetchUrl("ftp://example.com/file"));
    assert.throws(() => validateFetchUrl("https://user:pass@example.com"));
});

test("rejects non-standard source ports", () => {
    assert.throws(() => validateFetchUrl("https://example.com:8080"));
    assert.throws(() => validateFetchUrl("http://example.com:443"));
});

test("rejects private IP literals and local hostnames", async () => {
    await assert.rejects(resolvePublicIpv4("127.0.0.1"));
    await assert.rejects(resolvePublicIpv4("192.168.1.1"));
    await assert.rejects(resolvePublicIpv4("localhost"));
    await assert.rejects(resolvePublicIpv4("internal.local"));
});

test("extracts readable text and removes scripts and navigation", () => {
    const html = `
        <html>
            <body>
                <nav>Navigation must disappear</nav>
                <h1>Insulation options</h1>
                <p>Option A has a thermal conductivity of 0.035 W/mK.</p>
                <script>secretScript()</script>
                <footer>Footer must disappear</footer>
            </body>
        </html>
    `;

    const text = extractText(html);

    assert.match(text, /Insulation options/);
    assert.match(text, /0\.035 W\/mK/);
    assert.doesNotMatch(text, /secretScript/);
    assert.doesNotMatch(text, /Navigation must disappear/);
    assert.doesNotMatch(text, /Footer must disappear/);
});

test("decodes common HTML entities", () => {
    assert.equal(
        extractText("<p>Research &amp; analysis&nbsp;of &lt;options&gt;</p>"),
        "Research & analysis of <options>"
    );
});

test("marks unsafe URLs unavailable without making network requests", async () => {
    const results = await fetchSourceEvidence([
        { title: "Localhost", url: "http://127.0.0.1/private" },
        { title: "Invalid scheme", url: "file:///etc/passwd" },
        { title: "Credentials", url: "https://user:pass@example.com" }
    ]);

    assert.equal(results.length, 1);
    assert.equal(results[0].title, "Localhost");
    assert.equal(results[0].status, "unavailable");
    assert.equal(
        results[0].reason,
        "Source could not be safely retrieved"
    );
});
