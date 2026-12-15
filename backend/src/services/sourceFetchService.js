
const axios = require("axios");
const dns = require("node:dns").promises;
const net = require("node:net");
const { BlockList } = require("node:net");

const MAX_SOURCES = 8;
const MAX_REDIRECTS = 3;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_TEXT_CHARS = 10000;
const REQUEST_TIMEOUT_MS = 10000;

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

function extractText(html) {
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
        .trim()
        .slice(0, MAX_TEXT_CHARS);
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

async function fetchOneSource(source) {
    let currentUrl;

    try {
        currentUrl = validateFetchUrl(source.url);

        for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
            const response = await requestSource(currentUrl);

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
            const text = contentType.includes("text/plain")
                ? rawText.slice(0, MAX_TEXT_CHARS).trim()
                : extractText(rawText);

            if (text.length < 100) {
                throw new Error("Source contains too little readable text");
            }

            return {
                title: String(source.title || "").slice(0, 300),
                url: source.url,
                status: "retrieved",
                contentType,
                fetchedAt: new Date().toISOString(),
                text
            };
        }

        throw new Error("Source could not be retrieved");
    } catch (error) {
        return {
            title: String(source.title || "").slice(0, 300),
            url: String(source.url || "").slice(0, 2000),
            status: "unavailable",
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

    return Promise.all(uniqueSources.map(fetchOneSource));
}

module.exports = {
    fetchSourceEvidence,
    extractText,
    validateFetchUrl,
    resolvePublicIpv4,
    isPublicIpv4
};
