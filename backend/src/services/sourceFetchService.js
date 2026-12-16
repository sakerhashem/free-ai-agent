
const axios = require("axios");
const dns = require("node:dns").promises;
const net = require("node:net");
const { BlockList } = require("node:net");

const MAX_SOURCES = 8;
const MAX_REDIRECTS = 3;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_TEXT_CHARS = 10000;
const REQUEST_TIMEOUT_MS = 10000;
const MIN_USABLE_TEXT_CHARS = 100;
const MIN_USABLE_WORDS = 20;
const SEARCH_STOP_WORDS = new Set([
    "about", "after", "also", "and", "are", "for", "from", "how",
    "into", "official", "that", "the", "their", "this", "what",
    "when", "where", "which", "with", "een", "voor", "van", "is",
    "dat", "de", "het", "een", "als", "aan", "bij", "door", "op",
    "te", "uit", "over", "in"
]);

const blockedIpv4 = new BlockList();

[
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4]
].forEach(([subnet, prefix]) => {
    blockedIpv4.addSubnet(subnet, prefix, "ipv4");
});

function isPublicIpv4(address) {
    return (
        net.isIPv4(address) &&
        !blockedIpv4.check(address, "ipv4")
    );
}

function validateFetchUrl(value) {
    let url;

    try {
        url = new URL(value);
    } catch {
        throw new Error("Invalid source URL");
    }

    if (!["http:", "https:"].includes(url.protocol)) {
        throw new Error("Unsupported source protocol");
    }

    if (url.username || url.password) {
        throw new Error("Source URL credentials are not allowed");
    }

    if (url.port && !["80", "443"].includes(url.port)) {
        throw new Error("Non-standard source port is not allowed");
    }

    if (url.protocol === "https:" && url.port === "80") {
        throw new Error("Invalid HTTPS port");
    }

    if (url.protocol === "http:" && url.port === "443") {
        throw new Error("Invalid HTTP port");
    }

    url.hash = "";
    return url;
}

async function resolvePublicIpv4(hostname) {
    const literalType = net.isIP(hostname);

    if (literalType === 6) {
        throw new Error("IPv6 source addresses are not supported");
    }

    if (literalType === 4) {
        if (!isPublicIpv4(hostname)) {
            throw new Error("Source address is not public");
        }

        return hostname;
    }

    const normalizedHost = hostname.toLowerCase();

    if (
        normalizedHost === "localhost" ||
        normalizedHost.endsWith(".localhost") ||
        normalizedHost.endsWith(".local") ||
        normalizedHost.endsWith(".internal")
    ) {
        throw new Error("Local source hostnames are not allowed");
    }

    const records = await dns.lookup(hostname, {
        all: true,
        family: 4,
        verbatim: true
    });

    if (!records.length) {
        throw new Error("Source hostname has no IPv4 address");
    }

    // Reject mixed public/private DNS answers instead of choosing one.
    if (records.some(record => !isPublicIpv4(record.address))) {
        throw new Error("Source hostname resolves to a non-public address");
    }

    return records[0].address;
}

function extractTextContent(html) {
    return html
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<(script|style|noscript|svg|nav|footer|header|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|section|article|h[1-6]|li|tr)>/gi, "\n")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&#(\d+);/g, (_, value) =>
            String.fromCodePoint(Number(value))
        )
        .replace(/&#x([0-9a-f]+);/gi, (_, value) =>
            String.fromCodePoint(parseInt(value, 16))
        )
        .replace(/[ \t]+/g, " ")
        .replace(/\n\s*/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

function extractText(html) {
    return extractTextContent(html).slice(0, MAX_TEXT_CHARS);
}

function truncateSourceText(value) {
    let text = value.slice(0, MAX_TEXT_CHARS);
    const lastCode = text.charCodeAt(text.length - 1);
    if (lastCode >= 0xD800 && lastCode <= 0xDBFF) text = text.slice(0, -1);
    return text;
}

function tokenizeQualityText(value) {
    return (String(value || "")
        .toLocaleLowerCase()
        .match(/[\p{L}\p{N}]+/gu) || [])
        .filter(term => term.length >= 2 && !SEARCH_STOP_WORDS.has(term));
}

function getRelevanceScore(query, text, source = {}) {
    const queryTerms = [...new Set(tokenizeQualityText(query))];
    if (queryTerms.length === 0) return 0;

    const textTerms = new Set(tokenizeQualityText(text));
    let matches = 0;

    for (const term of queryTerms) {
        if (textTerms.has(term)) matches += 1;
    }

    const normalizedQuery = tokenizeQualityText(query).join(" ");
    const normalizedText = tokenizeQualityText(text).join(" ");
    const phraseBonus = normalizedQuery.length >= 8 && normalizedText.includes(normalizedQuery)
        ? 0.15
        : 0;

    const textScore = matches / queryTerms.length;
    const coverage = matches / queryTerms.length;
    const enoughTerms = queryTerms.length <= 4
        ? matches >= 1
        : queryTerms.length <= 12
            ? coverage >= 0.25
            : coverage >= 0.15;

    if (!enoughTerms) return 0;

    return Math.min(1, textScore + phraseBonus);
}

function hasLowQualityPageSignals(text) {
    const normalized = text.toLocaleLowerCase();
    const errorSignals = [
        /(?:^|\n)\s*(?:404|500|502|503)\s*(?:[-:|]\s*)?(?:page )?(?:not found|error|unavailable)\b/i,
        /\b(?:page|resource|requested (?:page|resource)) (?:was )?not found\b/,
        /\b(?:internal )?server error\b/,
        /\b(?:service|server) unavailable\b/,
        /\b(?:access|request) denied\b/,
        /\b(?:you are )?unauthorized to (?:view|access|continue)\b/
    ];
    const cookieOrLoginSignals = [
        /\b(?:accept|allow) (?:all )?cookies? (?:to|before) (?:continue|proceed|browse)\b/,
        /\bcookie (?:consent|preferences?) (?:is )?(?:required|needed)\b/,
        /\b(?:sign|log) in to (?:continue|access|view) (?:this|the) (?:page|content|account)\b/,
        /\bplease (?:sign|log) in (?:to|before) (?:continue|access|view)\b/,
        /\bplease (?:sign|log) in before you can (?:continue|access|view)\b/
    ];

    return {
        errorPage: errorSignals.some(pattern => pattern.test(normalized)),
        cookieOrLogin: cookieOrLoginSignals.some(pattern => pattern.test(normalized))
    };
}

function assessSourceQuality({ query, text, source }) {
    const normalizedText = text.replace(/\s+/g, " ").trim();
    const words = tokenizeQualityText(normalizedText);
    const uniqueWords = new Set(words);
    const uniqueRatio = words.length ? uniqueWords.size / words.length : 0;
    const signals = hasLowQualityPageSignals(normalizedText);
    const relevanceScore = getRelevanceScore(query, normalizedText, source);

    if (signals.errorPage) {
        return {
            qualityStatus: "low_quality",
            qualityReason: "Page is an error or unavailable-page response.",
            relevanceScore
        };
    }

    if (
        signals.cookieOrLogin &&
        words.length < 180 &&
        (relevanceScore < 0.25 || words.length < 40)
    ) {
        return {
            qualityStatus: "low_quality",
            qualityReason: "Page is a cookie consent or login gate.",
            relevanceScore
        };
    }

    if (normalizedText.length < MIN_USABLE_TEXT_CHARS) {
        return {
            qualityStatus: "low_quality",
            qualityReason: "Page contains too little readable text.",
            relevanceScore
        };
    }

    if (
        words.length < MIN_USABLE_WORDS ||
        (words.length < 120 && uniqueRatio < 0.45)
    ) {
        return {
            qualityStatus: "low_quality",
            qualityReason: "Page contains little substantive information.",
            relevanceScore
        };
    }

    if (relevanceScore <= 0) {
        return {
            qualityStatus: "irrelevant",
            qualityReason: "Page content does not match the search query or task step.",
            relevanceScore
        };
    }

    return {
        qualityStatus: "relevant",
        qualityReason: "Page contains readable content relevant to the search query or task step.",
        relevanceScore
    };
}

async function requestSource(url) {
    const address = await resolvePublicIpv4(url.hostname);

    const lookup = (_hostname, options, callback) => {
        if (options?.all) {
            callback(null, [{ address, family: 4 }]);
        } else {
            callback(null, address, 4);
        }
    };

    return axios.get(url.toString(), {
        timeout: REQUEST_TIMEOUT_MS,
        maxRedirects: 0,
        maxContentLength: MAX_RESPONSE_BYTES,
        maxBodyLength: MAX_RESPONSE_BYTES,
        responseType: "text",
        transformResponse: [(data) => data],
        validateStatus: () => true,
        proxy: false,
        lookup,
        family: 4,
        headers: {
            "User-Agent": "FreeAI-Agent-Research/1.0",
            Accept: "text/html,text/plain,application/xhtml+xml"
        }
    });
}

async function fetchOneSource(source, { request = requestSource, now = () => new Date() } = {}) {
    let currentUrl;
    let requestedUrl;
    const redirectChain = [];

    try {
        currentUrl = validateFetchUrl(source.url);
        requestedUrl = currentUrl.toString();
        redirectChain.push(requestedUrl);

        for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
            const response = await request(currentUrl);

            if ([301, 302, 303, 307, 308].includes(response.status)) {
                if (redirect === MAX_REDIRECTS) {
                    throw new Error("Too many redirects");
                }

                const location = response.headers.location;

                if (!location) {
                    throw new Error("Redirect has no location");
                }

                currentUrl = validateFetchUrl(
                    new URL(location, currentUrl).toString()
                );
                redirectChain.push(currentUrl.toString());
                continue;
            }

            if (response.status < 200 || response.status >= 300) {
                throw new Error(`Source returned HTTP ${response.status}`);
            }

            const contentType = String(
                response.headers["content-type"] || ""
            ).toLowerCase();

            if (
                !contentType.includes("text/html") &&
                !contentType.includes("application/xhtml+xml") &&
                !contentType.includes("text/plain")
            ) {
                throw new Error("Unsupported source content type");
            }

            const rawText = String(response.data || "");
            const fullText = contentType.includes("text/plain")
                ? rawText.trim()
                : extractTextContent(rawText);
            const textTruncated = fullText.length > MAX_TEXT_CHARS;
            const text = truncateSourceText(fullText);

            const query = typeof source.query === "string" && source.query.trim()
                ? source.query
                : source.description;
            const quality = assessSourceQuality({
                query,
                text,
                source: {
                    title: source.title,
                    domain: currentUrl.hostname
                }
            });

            return {
                title: String(source.title || "").slice(0, 300),
                url: currentUrl.toString(),
                requestedUrl,
                redirectChain,
                status: "retrieved",
                textTruncated,
                contentType,
                fetchedAt: now().toISOString(),
                ...(quality.qualityStatus === "relevant" ? { text } : {}),
                ...quality
            };
        }

        throw new Error("Source could not be retrieved");
    } catch (error) {
        return {
            title: String(source.title || "").slice(0, 300),
            url: String(source.url || "").slice(0, 2000),
            requestedUrl: requestedUrl || String(source.url || "").slice(0, 2000),
            redirectChain,
            status: "unavailable",
            textTruncated: false,
            qualityStatus: "unavailable",
            qualityReason: error.code === "ECONNABORTED"
                ? "Request timed out"
                : "Source could not be safely retrieved",
            reason: error.code === "ECONNABORTED"
                ? "Request timed out"
                : "Source could not be safely retrieved"
        };
    }
}

async function fetchSourceEvidence(sources = []) {
    const seen = new Set();

    const uniqueSources = sources
        .filter(source => source && typeof source.url === "string")
        .filter(source => {
            try {
                const url = validateFetchUrl(source.url).toString();

                if (seen.has(url)) return false;

                seen.add(url);
                return true;
            } catch {
                return false;
            }
        })
        .slice(0, MAX_SOURCES);

    return Promise.all(uniqueSources.map(source => fetchOneSource(source)));
}

module.exports = {
    MAX_SOURCES,
    fetchSourceEvidence,
    extractText,
    validateFetchUrl,
    resolvePublicIpv4,
    isPublicIpv4,
    getRelevanceScore,
    assessSourceQuality
};
