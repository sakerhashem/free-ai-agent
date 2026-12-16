
const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");

const {
    isPublicIpv4,
    validateFetchUrl,
    resolvePublicIpv4,
    extractText,
    fetchSourceEvidence,
    getRelevanceScore,
    assessSourceQuality
} = require("../../src/services/sourceFetchService");

async function fetchWithResponse(source, html) {
    const originalGet = axios.get;
    axios.get = async () => ({
        status: 200,
        headers: { "content-type": "text/html" },
        data: html
    });

    try {
        return await fetchSourceEvidence([source]);
    } finally {
        axios.get = originalGet;
    }
}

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

test("marks a relevant fetched page as usable evidence", async () => {
    const results = await fetchWithResponse({
        title: "Vinted seller fees",
        url: "https://vinted.be/seller-fees",
        query: "Vinted seller fees Belgium commission payment"
    }, `
        <html><body>
            <h1>Vinted seller fees in Belgium</h1>
            <p>Vinted charges sellers a commission for certain optional services.
            Sellers can review payment and payout information in their account.
            The fee details explain when a commission applies and how payments
            are processed for Belgian marketplace listings.</p>
        </body></html>
    `);

    assert.equal(results[0].status, "retrieved");
    assert.equal(results[0].qualityStatus, "relevant");
    assert.equal(results[0].qualityReason, "Page contains readable content relevant to the search query or task step.");
    assert.ok(results[0].relevanceScore > 0);
    assert.match(results[0].text, /Vinted seller fees/);
    assert.equal(results[0].url, "https://vinted.be/seller-fees");
    assert.equal(results[0].requestedUrl, "https://vinted.be/seller-fees");
    assert.deepEqual(results[0].redirectChain, ["https://vinted.be/seller-fees"]);
    assert.equal(results[0].textTruncated, false);
    assert.equal(Number.isNaN(Date.parse(results[0].fetchedAt)), false);
});

test("records the final redirected URL and the full source provenance", async () => {
    const originalGet = axios.get;
    const visited = [];
    axios.get = async value => {
        const url = new URL(value);
        visited.push(url.toString());
        if (url.pathname === "/old") {
            return {
                status: 302,
                headers: { location: "/new", "content-type": "text/html" },
                data: ""
            };
        }
        return {
            status: 200,
            headers: { "content-type": "text/html" },
            data: "<html><body><h1>Seller fees</h1><p>The seller commission applies to marketplace transactions. Payment details explain applicable fees, payout timing, and seller service terms.</p></body></html>"
        };
    };

    try {
        const [result] = await fetchSourceEvidence([{
            title: "Seller fees",
            url: "https://example.com/old",
            query: "seller fees commission marketplace"
        }]);
        assert.deepEqual(visited.map(value => new URL(value).pathname), ["/old", "/new"]);
        assert.equal(result.status, "retrieved");
        assert.equal(result.requestedUrl, "https://example.com/old");
        assert.equal(result.url, "https://example.com/new");
        assert.deepEqual(result.redirectChain, [
            "https://example.com/old",
            "https://example.com/new"
        ]);
    } finally {
        axios.get = originalGet;
    }
});

test("marks source text truncated instead of implying the full page was stored", async () => {
    const [result] = await fetchWithResponse({
        title: "Seller fees",
        url: "https://example.com/fees",
        query: "seller fees commission"
    }, `<html><body><p>${"Seller fees and commission terms apply to marketplace transactions. ".repeat(250)}</p></body></html>`);

    assert.equal(result.textTruncated, true);
    assert.equal(result.text.length, 10000);
});

test("marks a technically successful irrelevant page as irrelevant without evidence text", async () => {
    const results = await fetchWithResponse({
        title: "Community news",
        url: "https://vinted.be/community",
        query: "Catawiki seller fees commission"
    }, `
        <html><body>
            <h1>Community stories</h1>
            <p>Members share clothing inspiration, wardrobe stories, and seasonal
            style ideas. The community publishes interviews with local creators
            and recommendations about sustainable fashion and second-hand clothes.</p>
        </body></html>
    `);

    assert.equal(results[0].status, "retrieved");
    assert.equal(results[0].qualityStatus, "irrelevant");
    assert.equal(results[0].relevanceScore, 0);
    assert.equal(results[0].text, undefined);
});

test("marks empty and barely informative pages as low quality", async () => {
    const cases = [
        "<html><body><p>Short.</p></body></html>",
        "<html><body><p>Home Products About Contact FAQ Terms Privacy</p></body></html>"
    ];

    for (const html of cases) {
        const [result] = await fetchWithResponse({
            title: "Marketplace",
            url: "https://example.com/page",
            query: "marketplace seller fees"
        }, html);

        assert.equal(result.status, "retrieved");
        assert.equal(result.qualityStatus, "low_quality");
        assert.match(result.qualityReason, /little readable text|little substantive information/i);
        assert.equal(result.text, undefined);
    }
});

test("marks cookie consent and login gates as low quality", async () => {
    const pages = [
        "<html><body><p>We use cookies. Accept all cookies to continue browsing this website.</p></body></html>",
        "<html><body><p>Please sign in to continue. Create an account or log in to access seller fees.</p></body></html>"
    ];

    for (const html of pages) {
        const [result] = await fetchWithResponse({
            title: "Seller fees",
            url: "https://example.com/fees",
            query: "seller fees"
        }, html);

        assert.equal(result.qualityStatus, "low_quality");
        assert.match(result.qualityReason, /cookie consent or login gate/i);
        assert.equal(result.text, undefined);
    }
});

test("marks error pages as low quality", async () => {
    const [result] = await fetchWithResponse({
        title: "Seller fees",
        url: "https://example.com/fees",
        query: "seller fees"
    }, "<html><body><h1>404 Page not found</h1><p>The requested page could not be found.</p></body></html>");

    assert.equal(result.status, "retrieved");
    assert.equal(result.qualityStatus, "low_quality");
    assert.match(result.qualityReason, /error or unavailable-page/i);
    assert.equal(result.text, undefined);
});

test("keeps relevant content for long search queries without an absolute score cutoff", () => {
    const query = [
        "Vinted seller fees Belgium marketplace commission payment payout",
        "invoice taxation VAT business account terms conditions",
        "returns refunds shipping delivery buyer protection customer support",
        "listing promotion advertising analytics reporting settlement",
        "accounting audit compliance regulatory enforcement verification",
        "documentation records statements reconciliation dispute resolution"
    ].join(" ");
    const text = [
        "Vinted seller fees for Belgium explain commission and payment details.",
        "The seller account shows when fees apply and how payout calculations work.",
        "Marketplace listings include payment terms, invoice information, and seller",
        "protection details for transactions completed through the platform."
    ].join(" ");

    const score = getRelevanceScore(query, text, { title: "Vinted seller fees", domain: "vinted.be" });

    assert.ok(score > 0);
    assert.equal(assessSourceQuality({ query, text, source: { title: "Vinted seller fees" } }).qualityStatus, "relevant");
});

test("does not allow a relevant title or domain to compensate for irrelevant text", () => {
    const query = "Catawiki seller fees commission";
    const text = [
        "Community members share fashion inspiration and wardrobe stories.",
        "Local creators publish interviews about sustainable clothing and second-hand style.",
        "The article discusses seasonal trends and recommendations for clothing collections."
    ].join(" ");

    const score = getRelevanceScore(query, text, {
        title: "Catawiki seller fees commission",
        domain: "catawiki.com"
    });

    assert.equal(score, 0);
    assert.equal(
        assessSourceQuality({
            query,
            text,
            source: { title: "Catawiki seller fees commission", domain: "catawiki.com" }
        }).qualityStatus,
        "irrelevant"
    );
});

test("does not classify articles discussing error codes as error pages", () => {
    const text = [
        "A technical article explains HTTP 404, 500, and 503 response codes.",
        "It describes how developers diagnose unauthorized requests and create an account",
        "flows. The guide includes examples for debugging server responses and authentication."
    ].join(" ");

    const quality = assessSourceQuality({
        query: "HTTP error code debugging",
        text,
        source: { title: "HTTP error code guide", domain: "example.com" }
    });

    assert.equal(quality.qualityStatus, "relevant");
    assert.equal(quality.qualityReason, "Page contains readable content relevant to the search query or task step.");
});

test("distinguishes real error and login pages from substantive articles", () => {
    const cases = [
        {
            text: "404 Page not found. The requested resource could not be found.",
            expectedReason: /error or unavailable-page/
        },
        {
            text: "Please sign in before you can view this page. Sign in to continue.",
            expectedReason: /cookie consent or login gate/
        }
    ];

    for (const item of cases) {
        const quality = assessSourceQuality({
            query: "seller fees",
            text: item.text,
            source: { title: "Seller fees", domain: "example.com" }
        });

        assert.equal(quality.qualityStatus, "low_quality");
        assert.match(quality.qualityReason, item.expectedReason);
    }
});

test("requires proportional content overlap for long queries", () => {
    const query = [
        "Vinted seller fees Belgium marketplace commission payment payout",
        "invoice taxation VAT business account terms conditions",
        "returns refunds shipping delivery buyer protection customer support",
        "listing promotion advertising analytics reporting settlement",
        "accounting audit compliance regulatory enforcement verification",
        "documentation records statements reconciliation dispute resolution"
    ].join(" ");
    const text = [
        "The platform publishes a general account overview and support information.",
        "The article explains account navigation, contact options, and customer support.",
        "It includes instructions for profile settings, notifications, and help resources.",
        "Readers can find general guidance for account management and platform support.",
        "The remaining sections describe interface menus, preferences, and documentation."
    ].join(" ");

    assert.equal(getRelevanceScore(query, text, { title: "Vinted seller fees", domain: "vinted.be" }), 0);
    assert.equal(
        assessSourceQuality({
            query,
            text,
            source: { title: "Vinted seller fees", domain: "vinted.be" }
        }).qualityStatus,
        "irrelevant"
    );
});

test("supports relevant Dutch-language content", () => {
    const query = "Vinted verkoopkosten België commissie betaling uitbetaling";
    const text = [
        "Vinted vermeldt de verkoopkosten voor verkopers in België.",
        "De commissie en betaling worden uitgelegd, samen met informatie over uitbetaling.",
        "Verkopers kunnen de voorwaarden en kosten in hun account bekijken."
    ].join(" ");

    const score = getRelevanceScore(query, text, { title: "Verkoopkosten", domain: "vinted.be" });

    assert.ok(score >= 0.25);
    assert.equal(
        assessSourceQuality({
            query,
            text,
            source: { title: "Verkoopkosten", domain: "vinted.be" }
        }).qualityStatus,
        "relevant"
    );
});

test("does not expose request injection through fetchSourceEvidence", async () => {
    let calls = 0;

    await fetchSourceEvidence([{
        title: "Unsafe",
        url: "http://127.0.0.1/private"
    }], {
        request: async () => {
            calls += 1;
            return { status: 200, headers: { "content-type": "text/html" }, data: "unsafe" };
        }
    });

    assert.equal(calls, 0);
});
