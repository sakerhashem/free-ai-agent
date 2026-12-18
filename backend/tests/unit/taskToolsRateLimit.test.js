const test = require("node:test");
const assert = require("node:assert/strict");
const { createServiceRequestGate } = require("../../src/services/serviceRequestGate");
const { createWebSearch, createWebExtract, SAFE_TOOLS, validateSearchInput, validateExtractInput } = require("../../src/services/taskTools");

const API_KEY = "tvly-test-key";

function tavilyResult(overrides = {}) {
    return {
        title: "Clean energy report",
        url: "https://research.example.org/reports/clean-energy",
        content: "Solar and wind capacity increased during the year.",
        published_date: "2026-02-01",
        ...overrides
    };
}

test("web_search calls Tavily and returns normalized source data", async () => {
    let request;
    const webSearch = createWebSearch({
        apiKey: API_KEY,
        requestGate: { run: operation => operation() },
        httpPost: async (...args) => {
            request = args;
            return { data: { results: [tavilyResult()] } };
        }
    });

    const result = await webSearch({ query: "  clean   energy Belgium  ", limit: 3 });
    assert.equal(request[0], "https://api.tavily.com/search");
    assert.equal(request[1].query, "clean energy Belgium");
    assert.equal(request[1].max_results, 15);
    assert.equal(request[2].headers.Authorization, `Bearer ${API_KEY}`);
    assert.equal(request[2].timeout, 10000);
    assert.deepEqual(result, {
        source: "Tavily Search",
        query: "clean energy Belgium",
        results: [{
            title: "Clean energy report",
            url: "https://research.example.org/reports/clean-energy",
            snippet: "Solar and wind capacity increased during the year.",
            domain: "research.example.org",
            sourceType: "general",
            sourcePriority: 3,
            relevanceScore: 0.4,
            combinedScore: 0.4125,
            publishedDate: "2026-02-01"
        }],
        quality: {
            validSources: 1,
            rejectedResults: 0,
            duplicatesRemoved: 0,
            rejectedForRelevance: 0,
            officialSources: 0,
            academicSources: 0,
            generalSources: 1
        }
    });
});

test("returns several valid results and enforces the result and field limits", async () => {
    const webSearch = createWebSearch({
        apiKey: API_KEY,
        requestGate: { run: operation => operation() },
        httpPost: async () => ({ data: { results: Array.from({ length: 8 }, (_, index) => tavilyResult({
            title: `Title ${index} ${"é".repeat(300)}`,
            url: `https://research.example.org/reports/clean-energy-${index}`,
            content: `current energy statistics ${"évidence ".repeat(100)}<b>fresh</b>\nresult`,
            published_date: "2026-02-01"
        })) } })
    });
    const result = await webSearch({ query: "current energy statistics", limit: 5 });
    assert.equal(result.results.length, 5);
    for (const item of result.results) {
        assert.ok(item.title.length <= 160);
        assert.ok(item.snippet.length <= 250);
        assert.ok(item.url.length <= 900);
        assert.equal(item.snippet.includes("<b>"), false);
        assert.equal(item.domain, "research.example.org");
    }
    assert.ok(Buffer.byteLength(JSON.stringify(result)) < 20 * 1024);
});

test("returns an empty result list for a valid no-results response", async () => {
    const webSearch = createWebSearch({
        apiKey: API_KEY,
        requestGate: { run: operation => operation() },
        httpPost: async () => ({ data: { results: [] } })
    });
    assert.deepEqual(await webSearch({ query: "no matching documents" }), {
        source: "Tavily Search",
        query: "no matching documents",
        results: [],
        quality: {
            validSources: 0,
            rejectedResults: 0,
            duplicatesRemoved: 0,
            rejectedForRelevance: 0,
            officialSources: 0,
            academicSources: 0,
            generalSources: 0
        }
    });
});

test("requires a Tavily key and does not silently use Wikipedia", async () => {
    let calls = 0;
    const webSearch = createWebSearch({
        apiKey: " ",
        httpPost: async () => { calls += 1; }
    });
    await assert.rejects(webSearch({ query: "energy" }), error => {
        assert.equal(error.name, "ConfigurationError");
        assert.equal(error.errorCategory, "permanent");
        assert.equal(error.service, "Tavily Search");
        assert.match(error.message, /TAVILY_API_KEY/);
        return true;
    });
    assert.equal(calls, 0);
    assert.deepEqual(Object.keys(SAFE_TOOLS).sort(), ["analyze_text", "web_extract", "web_search"]);
});

test("reads TAVILY_API_KEY at invocation time for backend dotenv load order", async () => {
    const previousKey = process.env.TAVILY_API_KEY;
    let authorization;
    const webSearch = createWebSearch({
        requestGate: { run: operation => operation() },
        httpPost: async (_url, _body, config) => {
            authorization = config.headers.Authorization;
            return { data: { results: [tavilyResult()] } };
        }
    });
    try {
        process.env.TAVILY_API_KEY = "tvly-loaded-after-module-import";
        await webSearch({ query: "energy" });
        assert.equal(authorization, "Bearer tvly-loaded-after-module-import");
    } finally {
        if (previousKey === undefined) delete process.env.TAVILY_API_KEY;
        else process.env.TAVILY_API_KEY = previousKey;
    }
});

test("rejects malformed Tavily response data and filters unusable URLs/results", async () => {
    const malformed = createWebSearch({
        apiKey: API_KEY,
        requestGate: { run: operation => operation() },
        httpPost: async () => ({ data: { results: {} } })
    });
    await assert.rejects(malformed({ query: "energy" }), /invalid response/i);

    const filtered = createWebSearch({
        apiKey: API_KEY,
        requestGate: { run: operation => operation() },
        httpPost: async () => ({ data: { results: [
            tavilyResult({ url: "javascript:alert(1)" }),
            tavilyResult({ url: "https://user:pass@example.org/private" }),
            tavilyResult({ content: "  " }),
            tavilyResult()
        ] } })
    });
    assert.equal((await filtered({ query: "energy" })).results.length, 1);
});

test("maps Tavily timeouts, provider errors, and 429 Retry-After for the worker retry policy", async () => {
    for (const [failure, status, category, retryAfter] of [
        [Object.assign(new Error("too many requests"), { response: { status: 429, headers: { "retry-after": "8" } } }), 429, "rate_limited", 8000],
        [Object.assign(new Error("provider unavailable"), { response: { status: 503 } }), 503, "transient", null],
        [Object.assign(new Error("timeout"), { code: "ECONNABORTED" }), null, "transient", null]
    ]) {
        const gate = createServiceRequestGate({ sleep: async () => {}, random: () => 0.5 });
        const webSearch = createWebSearch({ apiKey: API_KEY, requestGate: gate, httpPost: async () => { throw failure; } });
        await assert.rejects(webSearch({ query: "safe test" }), error => {
            assert.equal(error.name, "ExternalServiceError");
            assert.equal(error.service, "Tavily Search");
            assert.equal(error.status, status);
            assert.equal(error.errorCategory, category);
            assert.equal(error.retryAfterMs, retryAfter);
            assert.doesNotMatch(error.message, /safe test|too many requests|provider unavailable/i);
            return true;
        });
        if (status === 429) assert.equal(gate.getBlockedUntil() > Date.now(), true);
    }
});

test("web research requests are serialized and a 429 cools down queued requests", async () => {
    let clock = 0;
    const waits = [];
    const gate = createServiceRequestGate({
        now: () => clock,
        sleep: async milliseconds => { waits.push(milliseconds); clock += milliseconds; },
        random: () => 0.5,
        baseDelayMs: 1000,
        maxDelayMs: 10000
    });
    let active = 0;
    let maxActive = 0;
    let calls = 0;
    const webSearch = createWebSearch({
        apiKey: API_KEY,
        requestGate: gate,
        httpPost: async () => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            calls += 1;
            await new Promise(resolve => setImmediate(resolve));
            active -= 1;
            if (calls === 1) {
                throw Object.assign(new Error("rate limited"), {
                    response: { status: 429, headers: { "retry-after": "4" } }
                });
            }
            return { data: { results: [] } };
        }
    });

    const outcomes = await Promise.allSettled([
        webSearch({ query: "one" }),
        webSearch({ query: "two" })
    ]);
    assert.equal(maxActive, 1);
    assert.equal(outcomes[0].status, "rejected");
    assert.equal(outcomes[1].status, "fulfilled");
    assert.deepEqual(waits, [4000]);
});

test("validates only bounded, non-empty search input", () => {
    assert.deepEqual(validateSearchInput({ query: "  current   sources ", limit: 5 }), {
        query: "current sources", limit: 5
    });
    assert.equal(validateSearchInput({ query: "x".repeat(300) }).query.length, 300);
    assert.throws(() => validateSearchInput({ query: "x".repeat(301) }), /cannot exceed 300/);
    assert.throws(() => validateSearchInput({ query: "" }), /cannot be empty/);
    assert.throws(() => validateSearchInput({ query: "   \n\t " }), /cannot be empty/);
    assert.throws(() => validateSearchInput({ query: "x", limit: 6 }), /1 to 5/);
});

test("rejects localhost and private IP addresses", async () => {
    const { normalizeTavilyResult } = require("../../src/services/taskTools");

    for (const url of [
        "http://localhost/test",
        "http://127.0.0.1/test",
        "http://192.168.1.10/test",
        "http://10.0.0.1/test",
        "http://172.16.0.1/test"
    ]) {
        assert.equal(normalizeTavilyResult(tavilyResult({ url })), null);
    }
});

test("rejects incomplete URLs and low-quality source content", async () => {
    const { normalizeTavilyResult } = require("../../src/services/taskTools");

    for (const result of [
        tavilyResult({ url: "https://www/" }),
        tavilyResult({ url: "https://example.org/..." }),
        tavilyResult({ title: "Untitled" }),
        tavilyResult({ content: "No information." })
    ]) {
        assert.equal(normalizeTavilyResult(result), null);
    }
});

test("removes duplicate URLs while ignoring fragments but preserving trailing slashes", async () => {
    const { deduplicateSearchResults, normalizeTavilyResult } = require("../../src/services/taskTools");

    const first = normalizeTavilyResult(tavilyResult());
    const duplicate = normalizeTavilyResult(tavilyResult({
        url: "https://research.example.org/reports/clean-energy#section"
    }));
    const distinctPath = normalizeTavilyResult(tavilyResult({
        url: "https://research.example.org/reports/clean-energy/"
    }));

    assert.equal(deduplicateSearchResults([first, duplicate]).length, 1);
    assert.equal(deduplicateSearchResults([first, distinctPath]).length, 2);
});

test("keeps URLs with different path casing as separate sources", () => {
    const { deduplicateSearchResults, normalizeTavilyResult } =
        require("../../src/services/taskTools");

    const upper = normalizeTavilyResult(tavilyResult({
        url: "https://research.example.org/Reports"
    }));

    const lower = normalizeTavilyResult(tavilyResult({
        url: "https://research.example.org/reports"
    }));

    assert.equal(deduplicateSearchResults([upper, lower]).length, 2);
});


test("classifies official, academic and general sources", () => {
    const { classifySearchSource } = require("../../src/services/taskTools");

    assert.deepEqual(classifySearchSource("www.gov.uk"), {
        sourceType: "official",
        sourcePriority: 1
    });

    assert.deepEqual(classifySearchSource("www.europa.eu"), {
        sourceType: "official",
        sourcePriority: 1
    });

    assert.deepEqual(classifySearchSource("university.edu"), {
        sourceType: "academic",
        sourcePriority: 2
    });

    assert.deepEqual(classifySearchSource("research.example.org"), {
        sourceType: "general",
        sourcePriority: 3
    });
});

test("classifies official Vinted, eBay and Catawiki domains", () => {
    const { classifySearchSource, getOfficialCommercialPlatform } =
        require("../../src/services/taskTools");

    for (const [hostname, platform] of [
        ["vinted.com", "vinted"],
        ["www.vinted.de", "vinted"],
        ["ebay.com", "ebay"],
        ["sellercentre.ebay.co.uk", "ebay"],
        ["catawiki.com", "catawiki"],
        ["help.catawiki.com", "catawiki"]
    ]) {
        assert.deepEqual(classifySearchSource(hostname), {
            sourceType: "official",
            sourcePriority: 1
        });
        assert.equal(getOfficialCommercialPlatform(hostname), platform);
    }
});

test("classifies the official 2dehands domain", () => {
    const { classifySearchSource, getOfficialCommercialPlatform } =
        require("../../src/services/taskTools");

    assert.deepEqual(classifySearchSource("www.2dehands.be"), {
        sourceType: "official",
        sourcePriority: 1
    });
    assert.equal(getOfficialCommercialPlatform("www.2dehands.be"), "twoDehands");
});

test("rejects lookalike and spoof commercial domains", () => {
    const { classifySearchSource, getOfficialCommercialPlatform } =
        require("../../src/services/taskTools");

    for (const hostname of [
        "vinted.example.com",
        "fake-vinted.com",
        "ebay.example.com",
        "not-ebay.com",
        "catawiki.example.com",
        "catawiki-shop.com"
    ]) {
        assert.equal(getOfficialCommercialPlatform(hostname), null);
        assert.deepEqual(classifySearchSource(hostname), {
            sourceType: "general",
            sourcePriority: 3
        });
    }
});

test("classifies official government subdomains without accepting arbitrary gov text", () => {
    const { classifySearchSource } = require("../../src/services/taskTools");

    for (const hostname of ["department.gov.au", "agency.gov.in", "www.department.gov.au"]) {
        assert.deepEqual(classifySearchSource(hostname), {
            sourceType: "official",
            sourcePriority: 1
        });
    }

    for (const hostname of ["gov.example.com", "fake-gov.com", "government.example.org"]) {
        assert.deepEqual(classifySearchSource(hostname), {
            sourceType: "general",
            sourcePriority: 3
        });
    }
});

test("ranks official sources before academic and general sources", () => {
    const { rankSearchResults } = require("../../src/services/taskTools");

    const results = [
        { title: "General", sourcePriority: 3 },
        { title: "Academic", sourcePriority: 2 },
        { title: "Official", sourcePriority: 1 }
    ];

    assert.deepEqual(
        rankSearchResults(results).map(result => result.title),
        ["Official", "Academic", "General"]
    );
});

test("preserves original order within the same source priority", () => {
    const { rankSearchResults } = require("../../src/services/taskTools");

    const results = [
        { title: "Official A", sourcePriority: 1 },
        { title: "Official B", sourcePriority: 1 },
        { title: "General A", sourcePriority: 3 },
        { title: "General B", sourcePriority: 3 }
    ];

    assert.deepEqual(
        rankSearchResults(results).map(result => result.title),
        ["Official A", "Official B", "General A", "General B"]
    );
});

test("ranks relevant official sources above general blogs", () => {
    const { rankSearchResults } = require("../../src/services/taskTools");

    const results = [
        {
            title: "Marketplace seller fees overview",
            snippet: "A commercial blog discusses marketplace fees.",
            domain: "seller-guide.example",
            sourcePriority: 3
        },
        {
            title: "Vinted seller fees",
            snippet: "Official Vinted seller fees and payment information.",
            domain: "vinted.com",
            sourcePriority: 1
        }
    ];

    assert.equal(
        rankSearchResults(results, "Vinted seller fees")[0].domain,
        "vinted.com"
    );
});

test("does not let an irrelevant official source outrank relevant results", () => {
    const { rankSearchResults } = require("../../src/services/taskTools");

    const results = [
        {
            title: "Vinted community news",
            snippet: "Read about clothing trends and community stories.",
            domain: "vinted.com",
            sourcePriority: 1,
            tavilyScore: 0.99
        },
        {
            title: "Catawiki seller fees",
            snippet: "Catawiki seller fees and commission details.",
            domain: "fees.example.org",
            sourcePriority: 3
        }
    ];

    assert.equal(
        rankSearchResults(results, "Catawiki seller fees")[0].domain,
        "fees.example.org"
    );
});

test("keeps locally relevant results for long search queries", () => {
    const { rankSearchResults, getLocalRelevanceScore } =
        require("../../src/services/taskTools");

    const query = [
        "Vinted seller fees Belgium marketplace commission payment payout",
        "invoice taxation VAT business account terms conditions",
        "returns refunds shipping delivery buyer protection customer support",
        "listing promotion advertising analytics reporting settlement",
        "accounting audit compliance regulatory enforcement verification",
        "documentation records statements reconciliation dispute resolution"
    ].join(" ");
    const result = {
        title: "Vinted seller fees Belgium",
        snippet: "Official Vinted seller fees and payment information for Belgium.",
        domain: "vinted.be",
        sourcePriority: 1
    };

    assert.ok(getLocalRelevanceScore(query, result) < 0.12);
    assert.deepEqual(
        rankSearchResults([result], query).map(item => item.domain),
        ["vinted.be"]
    );
});

test("filters irrelevant official sources and reports relevance statistics", async () => {
    const webSearch = createWebSearch({
        apiKey: API_KEY,
        requestGate: { run: operation => operation() },
        httpPost: async () => ({ data: { results: [
            tavilyResult({
                title: "Vinted community stories",
                url: "https://vinted.com/community",
                content: "Discover clothing trends and community stories."
            }),
            tavilyResult({
                title: "Catawiki seller fees",
                url: "https://catawiki.com/seller-fees",
                content: "Catawiki seller fees and commission information."
            })
        ] } })
    });

    const result = await webSearch({ query: "Catawiki seller fees", limit: 5 });

    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].domain, "catawiki.com");
    assert.equal(result.results[0].officialPlatform, "catawiki");
    assert.equal(result.quality.rejectedForRelevance, 1);
    assert.equal(result.quality.officialSources, 1);
    assert.equal(result.quality.academicSources, 0);
    assert.equal(result.quality.generalSources, 0);
});

test("uses local relevance when Tavily score is missing", async () => {
    const webSearch = createWebSearch({
        apiKey: API_KEY,
        requestGate: { run: operation => operation() },
        httpPost: async () => ({ data: { results: [
            tavilyResult({
                title: "eBay seller fees",
                url: "https://www.ebay.com/help/selling",
                content: "Official eBay seller fees for marketplace listings."
            })
        ] } })
    });

    const result = await webSearch({ query: "eBay seller fees", limit: 5 });

    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].tavilyScore, undefined);
    assert.ok(result.results[0].relevanceScore > 0.12);
    assert.equal(result.results[0].officialPlatform, "ebay");
});

test("uses Tavily score as an optional relevance signal", async () => {
    const webSearch = createWebSearch({
        apiKey: API_KEY,
        requestGate: { run: operation => operation() },
        httpPost: async () => ({ data: { results: [
            tavilyResult({
                title: "eBay seller fees",
                url: "https://www.ebay.com/help/selling",
                content: "Official eBay seller fees for marketplace listings.",
                score: 0.95
            })
        ] } })
    });

    const result = await webSearch({ query: "eBay seller fees", limit: 5 });

    assert.equal(result.results[0].tavilyScore, 0.95);
    assert.ok(result.results[0].relevanceScore > 0.7);
});

test("rejects missing or empty snippets before ranking", async () => {
    const webSearch = createWebSearch({
        apiKey: API_KEY,
        requestGate: { run: operation => operation() },
        httpPost: async () => ({ data: { results: [
            tavilyResult({ content: "" }),
            tavilyResult({ content: undefined }),
            tavilyResult()
        ] } })
    });

    const result = await webSearch({ query: "clean energy report", limit: 5 });

    assert.equal(result.results.length, 1);
    assert.equal(result.quality.rejectedResults, 2);
    assert.equal(result.quality.rejectedForRelevance, 0);
});


test("web_extract requests one public page through Tavily and bounds returned text", async () => {
    let request;
    const webExtract = createWebExtract({
        apiKey: API_KEY,
        requestGate: { run: operation => operation() },
        httpPost: async (...args) => {
            request = args;
            return { data: { results: [{
                url: "https://research.example.org/report",
                title: "Research report",
                raw_content: `Useful research content ${"evidence ".repeat(2000)}`
            }] } };
        }
    });
    const result = await webExtract({ url: "https://research.example.org/report#overview" });
    assert.equal(request[0], "https://api.tavily.com/extract");
    assert.deepEqual(request[1].urls, ["https://research.example.org/report"]);
    assert.equal(request[1].format, "text");
    assert.equal(request[2].headers.Authorization, `Bearer ${API_KEY}`);
    assert.equal(request[2].timeout, 15000);
    assert.equal(result.source, "Tavily Extract");
    assert.equal(result.url, "https://research.example.org/report");
    assert.equal(result.title, "Research report");
    assert.ok(result.content.length <= 10000);
});

test("web_extract accepts only bounded public HTTPS URLs", () => {
    assert.deepEqual(validateExtractInput({ url: " https://example.org/article#section " }), {
        url: "https://example.org/article"
    });
    for (const url of [
        "http://example.org/article",
        "ftp://example.org/article",
        "https://localhost/private",
        "https://127.0.0.1/private",
        "https://192.168.1.1/private",
        "https://user:pass@example.org/private",
        "https://example.org:8443/private",
        "https://example.org/" + "x".repeat(900)
    ]) {
        assert.throws(() => validateExtractInput({ url }), /public HTTPS|900 characters/);
    }
    assert.throws(() => validateExtractInput({ url: "https://example.org", extra: true }), /unsupported fields/);
});

test("web_extract requires the configured Tavily API key and does not make a request", async () => {
    let calls = 0;
    const webExtract = createWebExtract({
        apiKey: "",
        httpPost: async () => { calls += 1; }
    });
    await assert.rejects(webExtract({ url: "https://example.org" }), error => {
        assert.equal(error.name, "ConfigurationError");
        assert.equal(error.service, "Tavily Extract");
        assert.equal(error.errorCategory, "permanent");
        return true;
    });
    assert.equal(calls, 0);
});

test("web_extract rejects malformed responses and empty page text", async () => {
    const malformed = createWebExtract({
        apiKey: API_KEY,
        requestGate: { run: operation => operation() },
        httpPost: async () => ({ data: { results: {} } })
    });
    await assert.rejects(malformed({ url: "https://example.org" }), /invalid response/i);

    const empty = createWebExtract({
        apiKey: API_KEY,
        requestGate: { run: operation => operation() },
        httpPost: async () => ({ data: { results: [{ raw_content: "  " }] } })
    });
    await assert.rejects(empty({ url: "https://example.org" }), error => {
        assert.equal(error.name, "NoExtractableContentError");
        assert.equal(error.errorCategory, "permanent");
        return true;
    });
});
