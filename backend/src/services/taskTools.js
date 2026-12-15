const axios = require("axios");
const createServiceRequestGate = require("./serviceRequestGate");
const { toExternalServiceError } = require("./retryPolicy");

const MAX_SEARCH_RESULTS = 5;
const MAX_SEARCH_QUERY_LENGTH = 300;
const MAX_TITLE_LENGTH = 160;
const MAX_URL_LENGTH = 900;
const MAX_SNIPPET_LENGTH = 250;
const TAVILY_SEARCH_URL = "https://api.tavily.com/search";
const tavilyRequestGate = createServiceRequestGate({ baseDelayMs: 5000, maxDelayMs: 300000 });

function normalizeSearchQuery(value) {
    if (typeof value !== "string") {
        throw new TypeError("web_search requires a text query.");
    }
    const query = value.trim().replace(/\s+/g, " ");
    if (!query) throw new TypeError("web_search query cannot be empty.");
    if (query.length > MAX_SEARCH_QUERY_LENGTH) {
        throw new TypeError(`web_search query cannot exceed ${MAX_SEARCH_QUERY_LENGTH} characters.`);
    }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(query)) {
        throw new TypeError("web_search query contains unsafe characters.");
    }
    return query;
}

function validateSearchInput(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new TypeError("web_search input must be an object.");
    }

    const allowedKeys = new Set(["query", "limit"]);
    if (Object.keys(input).some(key => !allowedKeys.has(key))) {
        throw new TypeError("web_search input contains unsupported fields.");
    }

    const query = normalizeSearchQuery(input.query);

    const limit = input.limit ?? 5;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SEARCH_RESULTS) {
        throw new TypeError(`web_search limit must be an integer from 1 to ${MAX_SEARCH_RESULTS}.`);
    }

    return { query, limit };
}

function validateAnalysisInput(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new TypeError("analyze_text input must be an object.");
    }

    if (Object.keys(input).some(key => key !== "text")) {
        throw new TypeError("analyze_text input contains unsupported fields.");
    }

    if (typeof input.text !== "string") {
        throw new TypeError("analyze_text requires text.");
    }

    const text = input.text.trim();
    if (!text || text.length > 5000) {
        throw new TypeError("analyze_text text must contain 1 to 5000 characters.");
    }

    return { text };
}

function normalizeText(value, maxLength) {
    return value
        .replace(/<[^>]*>/g, " ")
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLength);
}

function isPublicSearchHostname(hostname) {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");

    if (
        !host ||
        host === "localhost" ||
        host.endsWith(".localhost") ||
        host.endsWith(".local") ||
        host.endsWith(".internal")
    ) return false;

    const net = require("node:net");
    const ipVersion = net.isIP(host);

    if (ipVersion === 4) {
        const parts = host.split(".").map(Number);
        const [a, b] = parts;

        return !(
            a === 0 || a === 10 || a === 127 ||
            a >= 224 ||
            (a === 100 && b >= 64 && b <= 127) ||
            (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) ||
            (a === 192 && b === 0) ||
            (a === 198 && (b === 18 || b === 19))
        );
    }

    if (ipVersion === 6) {
        return !(
            host === "::" ||
            host === "::1" ||
            host.startsWith("fc") ||
            host.startsWith("fd") ||
            /^fe[89ab]/.test(host) ||
            host.startsWith("2001:db8:")
        );
    }

    return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(host);
}


function classifySearchSource(hostname) {
    const host = hostname.toLowerCase().replace(/^www\./, "");

    // Overheid en officiële internationale instellingen
    const governmentDomains = [
        "europa.eu",
        "who.int",
        "un.org",
        "oecd.org",
        "worldbank.org",
        "imf.org"
    ];

    const officialGovernmentDomains = [
        "gov.uk",
        "gov.be",
        "gouv.fr",
        "canada.ca",
        "europa.eu",
        ...governmentDomains
    ];

    const isGovernment =
        host.endsWith(".gov") ||
        host.includes(".gov.") ||
        officialGovernmentDomains.some(domain =>
            host === domain || host.endsWith(`.${domain}`)
        );

    if (isGovernment) {
        return { sourceType: "official", sourcePriority: 1 };
    }

    // Universiteiten en onderzoeksinstellingen
    const isAcademic =
        host.endsWith(".edu") ||
        host.endsWith(".ac.uk") ||
        host.endsWith(".edu.au") ||
        host.endsWith(".edu.be") ||
        host.endsWith(".ac.be");

    if (isAcademic) {
        return { sourceType: "academic", sourcePriority: 2 };
    }

    return { sourceType: "general", sourcePriority: 3 };
}

function rankSearchResults(results) {
    return results
        .map((result, index) => ({ result, index }))
        .sort((a, b) =>
            a.result.sourcePriority - b.result.sourcePriority ||
            a.index - b.index
        )
        .map(item => item.result);
}


function normalizeTavilyResult(result) {
    if (!result || typeof result !== "object" || Array.isArray(result)) return null;

    const title = typeof result.title === "string"
        ? normalizeText(result.title, MAX_TITLE_LENGTH)
        : "";

    const snippet = typeof result.content === "string"
        ? normalizeText(result.content, MAX_SNIPPET_LENGTH)
        : "";

    if (
        !title ||
        title.length < 5 ||
        /^(untitled|no title|search result|unknown)$/i.test(title) ||
        !snippet ||
        snippet.length < 25 ||
        snippet.split(/\s+/).length < 4 ||
        typeof result.url !== "string" ||
        !result.url.trim() ||
        result.url.length > MAX_URL_LENGTH
    ) return null;

    let url;

    try {
        url = new URL(result.url.trim());
    } catch {
        return null;
    }

    if (
        !["http:", "https:"].includes(url.protocol) ||
        /(?:\/\.\.\.?|\/…|\.{3}$|…$)/.test(url.pathname) ||
        !url.hostname ||
        url.username ||
        url.password ||
        !isPublicSearchHostname(url.hostname)
    ) return null;

    url.hash = "";

    const normalized = {
        title,
        url: url.toString(),
        snippet,
        domain: url.hostname.toLowerCase(),
        ...classifySearchSource(url.hostname)
    };

    const publishedDate = typeof result.published_date === "string"
        ? normalizeText(result.published_date, 40)
        : "";

    if (publishedDate) normalized.publishedDate = publishedDate;

    return normalized;
}

function deduplicateSearchResults(results) {
    const unique = new Map();

    for (const result of results) {
        const parsedUrl = new URL(result.url);
        parsedUrl.hash = "";
        parsedUrl.pathname = parsedUrl.pathname.replace(/\/+$/, "");

        const key = parsedUrl.toString();

        const existing = unique.get(key);

        if (!existing || result.snippet.length > existing.snippet.length) {
            unique.set(key, result);
        }
    }

    return [...unique.values()];
}

function createWebSearch({
    httpPost = axios.post,
    requestGate = tavilyRequestGate,
    apiKey
} = {}) {
    return async function webSearch(input) {
        const { query, limit } = validateSearchInput(input);
        const configuredApiKey = apiKey === undefined ? process.env.TAVILY_API_KEY : apiKey;
        if (typeof configuredApiKey !== "string" || !configuredApiKey.trim()) {
            const error = new Error("web_search requires TAVILY_API_KEY. Configure a Tavily Search API key to enable web research.");
            error.name = "ConfigurationError";
            error.errorCategory = "permanent";
            error.service = "Tavily Search";
            throw error;
        }

        let response;
        try {
            response = await requestGate.run(() => httpPost(TAVILY_SEARCH_URL, {
                query,
                search_depth: "basic",
                max_results: 15,
                include_answer: false,
                include_raw_content: false,
                include_images: false
            }, {
                headers: {
                    Authorization: `Bearer ${configuredApiKey.trim()}`,
                    "Content-Type": "application/json"
                },
                timeout: 10000,
                maxContentLength: 1024 * 1024,
                maxBodyLength: 32 * 1024
            }));
        } catch (error) {
            throw toExternalServiceError(error, "Tavily Search");
        }

        if (!response?.data || typeof response.data !== "object" || !Array.isArray(response.data.results)) {
            const error = new TypeError("Tavily Search returned an invalid response.");
            error.service = "Tavily Search";
            throw error;
        }

        const normalizedResults = response.data.results
            .map(normalizeTavilyResult)
            .filter(Boolean);

        const uniqueResults = deduplicateSearchResults(normalizedResults);
        const rankedResults = rankSearchResults(uniqueResults);
        const results = rankedResults.slice(0, limit);

        const rejectedResults = response.data.results.length - normalizedResults.length;

        return {
            source: "Tavily Search",
            query,
            results,
            quality: {
                validSources: results.length,
                rejectedResults,
                duplicatesRemoved: normalizedResults.length - uniqueResults.length
            }
        };
    };
}

const webSearch = createWebSearch();

function analyzeText(input) {
    const { text } = validateAnalysisInput(input);
    const words = text.match(/[\p{L}\p{N}]+/gu) || [];
    const frequencies = new Map();

    for (const word of words) {
        const normalized = word.toLocaleLowerCase();
        if (normalized.length < 4) continue;
        frequencies.set(normalized, (frequencies.get(normalized) || 0) + 1);
    }

    return {
        characterCount: text.length,
        wordCount: words.length,
        keyTerms: [...frequencies.entries()]
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .slice(0, 10)
            .map(([term, count]) => ({ term, count }))
    };
}

const SAFE_TOOLS = Object.freeze({
    web_search: Object.freeze({ validateInput: validateSearchInput, execute: webSearch }),
    analyze_text: Object.freeze({ validateInput: validateAnalysisInput, execute: analyzeText })
});

module.exports = {
    SAFE_TOOLS,
    validateSearchInput,
    normalizeSearchQuery,
    MAX_SEARCH_QUERY_LENGTH,
    validateAnalysisInput,
    webSearch,
    createWebSearch,
    normalizeTavilyResult,
    analyzeText,
    deduplicateSearchResults,
    isPublicSearchHostname,
    classifySearchSource,
    rankSearchResults
};
