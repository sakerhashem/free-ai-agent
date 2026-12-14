const axios = require("axios");
const createServiceRequestGate = require("./serviceRequestGate");
const { toExternalServiceError } = require("./retryPolicy");

const MAX_SEARCH_RESULTS = 5;
const wikipediaRequestGate = createServiceRequestGate({ baseDelayMs: 5000, maxDelayMs: 300000 });

function validateSearchInput(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new TypeError("web_search input must be an object.");
    }

    const allowedKeys = new Set(["query", "limit"]);
    if (Object.keys(input).some(key => !allowedKeys.has(key))) {
        throw new TypeError("web_search input contains unsupported fields.");
    }

    if (typeof input.query !== "string") {
        throw new TypeError("web_search requires a text query.");
    }

    const query = input.query.trim().replace(/\s+/g, " ");
    if (!query || query.length > 300 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(query)) {
        throw new TypeError("web_search query must contain 1 to 300 safe characters.");
    }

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

function createWebSearch({ httpGet = axios.get, requestGate = wikipediaRequestGate } = {}) {
    return async function webSearch(input) {
        const { query, limit } = validateSearchInput(input);
        let response;
        try {
            response = await requestGate.run(() => httpGet("https://en.wikipedia.org/w/api.php", {
                params: {
                    action: "query",
                    list: "search",
                    srsearch: query,
                    srlimit: limit,
                    format: "json",
                    origin: "*"
                },
                headers: { "User-Agent": "FreeAIAgent/1.0 (read-only research tool)" },
                timeout: 10000,
                maxContentLength: 1024 * 1024
            }));
        } catch (error) {
            throw toExternalServiceError(error, "Wikipedia API");
        }

        const results = response.data?.query?.search;
        if (!Array.isArray(results)) {
            throw new Error("web_search returned an invalid response.");
        }

        return {
            source: "Wikipedia",
            query,
            results: results.slice(0, limit).map(result => ({
                title: String(result.title || "").slice(0, 300),
                snippet: String(result.snippet || "").replace(/<[^>]*>/g, "").slice(0, 1000),
                url: Number.isSafeInteger(Number(result.pageid))
                    ? `https://en.wikipedia.org/?curid=${Number(result.pageid)}`
                    : `https://en.wikipedia.org/wiki/${encodeURIComponent(String(result.title || "").replace(/ /g, "_"))}`
            }))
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
    validateAnalysisInput,
    webSearch,
    createWebSearch,
    analyzeText
};
