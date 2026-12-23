const { isDeepStrictEqual } = require("node:util");
const { createHash, createHmac, timingSafeEqual } = require("node:crypto");

const LEGACY_REPORT_FORMAT = "task-final-report-v1";
const REPORT_FORMAT_V2 = "task-final-report-v2";
const CLAIM_EVIDENCE_VERSION = 2;

function createStepOutputDigest(output) {
    return createHash("sha256").update(JSON.stringify(output ?? null), "utf8").digest("hex");
}
const MAX_SNAPSHOT_SOURCES = 8;
const MAX_SNAPSHOT_SOURCE_TEXT_CHARS = 10000;
const MAX_CLAIM_EVIDENCE_SNAPSHOT_BYTES = 12 * 1024;
const MAX_FINAL_REPORT_BYTES = 16 * 1024;
const CLAIM_VALIDATION_STATUSES = new Set([
    "supported",
    "partially_supported",
    "contradicted",
    "insufficient_evidence"
]);

function normalizeReportSourceUrl(value) {
    if (typeof value !== "string") return null;

    try {
        const url = new URL(value.trim());
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
        url.hash = "";
        return url.toString();
    } catch {
        return null;
    }
}

function renderVerifiedClaimText(claimText, status) {
    if (status === "supported") return claimText;
    if (status === "partially_supported") return `Partially supported; not established: ${claimText}`;
    if (status === "contradicted") return `Conflicting evidence; no conclusion: ${claimText}`;
    return `Insufficient evidence to establish: ${claimText}`;
}

function buildVerifiedSummary(claimEvidence) {
    const counts = {
        supported: 0,
        partially_supported: 0,
        contradicted: 0,
        insufficient_evidence: 0
    };
    for (const claim of claimEvidence || []) {
        if (Object.hasOwn(counts, claim.validationStatus)) counts[claim.validationStatus] += 1;
    }

    return `Evidence review: ${counts.supported} supported, ${counts.partially_supported} partially supported, ${counts.contradicted} contradicted, and ${counts.insufficient_evidence} insufficient-evidence claims.`;
}

function buildClaimMissingInformation(claimEvidence) {
    return (claimEvidence || [])
        .filter(claim => claim.validationStatus !== "supported")
        .map(claim => {
            if (claim.validationStatus === "contradicted") {
                return `${claim.claimId}: retrieved source evidence conflicts with this claim; no definitive conclusion is presented.`;
            }
            if (claim.validationStatus === "partially_supported") {
                return `${claim.claimId}: source evidence supports only part of this claim; treat it as uncertain.`;
            }
            return `${claim.claimId}: relevant evidence was insufficient to establish this claim.`;
        });
}

function isGeneratedCoverageGapNote(value) {
    if (
        typeof value !== "string" ||
        !value.startsWith("Coverage gap: ") ||
        !value.endsWith(".")
    ) {
        return false;
    }

    let body = value.slice("Coverage gap: ".length, -1);

    const coverageMatch = body.match(
        /^requested \d+ research targets; stored web search evidence contains \d+(?:; |$)/
    );

    if (coverageMatch) {
        body = body.slice(coverageMatch[0].length);
    }

    if (!body) {
        return Boolean(coverageMatch);
    }

    return body.split("; ").every(entry =>
        /^(?:no relevant retrieved source|no official retrieved source) for "[\p{L}\p{N} &()'-]{1,80}"$/u.test(entry)
    );
}

function normalizedEvidenceText(value) {
    return typeof value === "string"
        ? value.normalize("NFC").replace(/\s+/g, " ").trim()
        : "";
}

function snapshotSourceContains(snapshotSource, quote) {
    const normalizedQuote = normalizedEvidenceText(quote);
    return snapshotSource.fragments.some(fragment =>
        normalizedEvidenceText(fragment.text).includes(normalizedQuote)
    );
}

function canonicalizeJson(value) {
    if (Array.isArray(value)) return value.map(canonicalizeJson);
    if (value && typeof value === "object") {
        return Object.keys(value).sort().reduce((result, key) => {
            result[key] = canonicalizeJson(value[key]);
            return result;
        }, {});
    }
    return value;
}

function claimEvidencePayload(report) {
    const snapshot = report?.claimEvidenceSnapshot;
    return JSON.stringify(canonicalizeJson({
        ...report,
        claimEvidenceSnapshot: snapshot && typeof snapshot === "object"
            ? { sources: snapshot.sources }
            : snapshot
    }));
}

function assertClaimEvidenceSecret() {
    const secret = process.env.TASK_REPORT_HMAC_SECRET;
    if (
        typeof secret !== "string" ||
        secret.trim() !== secret ||
        Buffer.byteLength(secret, "utf8") < 32
    ) {
        throw new Error("Claim evidence signing is unavailable because its server secret is missing or invalid.");
    }
    return secret;
}

function createClaimEvidenceHmac(report) {
    return createHmac("sha256", assertClaimEvidenceSecret())
        .update(claimEvidencePayload(report), "utf8")
        .digest("hex");
}

function signFinalReport(report) {
    if (!report?.claimEvidenceSnapshot || !Array.isArray(report.claimEvidenceSnapshot.sources)) {
        throw new Error("Cannot sign a final report without a claim evidence snapshot.");
    }
    report.claimEvidenceSnapshot.claimEvidenceHmac = createClaimEvidenceHmac(report);
    return report;
}

function hasUsableStepOutput(output, toolName) {
    if (output === null || output === undefined) return false;
    if (typeof output === "string") return output.trim().length > 0;
    if (typeof output === "number") return Number.isFinite(output) && output > 0;
    if (typeof output === "boolean") return false;
    if (Array.isArray(output)) return output.some(item => hasUsableStepOutput(item));
    if (typeof output !== "object") return false;

    if (toolName === "web_search") {
        return Array.isArray(output.results) && output.results.some(result =>
            result && typeof result === "object" &&
            ((typeof result.title === "string" && result.title.trim()) ||
                (typeof result.snippet === "string" && result.snippet.trim()) ||
                (typeof result.url === "string" && result.url.trim()))
        );
    }

    return Object.values(output).some(value => hasUsableStepOutput(value));
}

function hasSubstantiveResearchContent(report, task) {
    if (report?.format === LEGACY_REPORT_FORMAT) return true;
    const taskText = `${task?.title || ""} ${task?.description || ""}`;
    const isResearchTask = /\b(research|compare|comparison|analy[sz]e|onderzoek|vergelijk|platform|provider)\b/i.test(taskText);
    if (!isResearchTask) return true;
    const substantive = [...(report?.findings || []), ...(report?.comparisons || [])]
        .some(value => typeof value === "string" && value.trim().length >= 18 &&
            value.trim().split(/\s+/).length >= 4 &&
            !/^(?:n\/?a|no findings|no comparisons|insufficient evidence|not available)[.! ]*$/i.test(value.trim()));
    return substantive;
}

function hasValidClaimEvidenceStructure(report) {
    if (report?.reportType === "software_execution") {
        const snapshot = report.claimEvidenceSnapshot;
        if (
            report.format !== REPORT_FORMAT_V2 ||
            report.claimEvidenceVersion !== CLAIM_EVIDENCE_VERSION ||
            !Array.isArray(report.claimEvidence) ||
            report.claimEvidence.length !== 0 ||
            !Array.isArray(report.findings) ||
            !report.findings.every(item => typeof item === "string" && item.trim()) ||
            !Array.isArray(report.comparisons) || report.comparisons.length !== 0 ||
            !Array.isArray(report.conclusions) ||
            !report.conclusions.every(item => typeof item === "string" && item.trim()) ||
            !Array.isArray(report.missingInformation) ||
            !report.missingInformation.every(item => typeof item === "string") ||
            !snapshot || typeof snapshot !== "object" || Array.isArray(snapshot) ||
            Object.keys(snapshot).some(field => !["sources", "claimEvidenceHmac"].includes(field)) ||
            !Array.isArray(snapshot.sources) || snapshot.sources.length !== 0 ||
            typeof snapshot.claimEvidenceHmac !== "string" ||
            !/^[a-f0-9]{64}$/.test(snapshot.claimEvidenceHmac)
        ) return false;
        try {
            const expected = Buffer.from(createClaimEvidenceHmac(report), "hex");
            const provided = Buffer.from(snapshot.claimEvidenceHmac, "hex");
            return expected.length === provided.length && timingSafeEqual(expected, provided);
        } catch {
            return false;
        }
    }
    if (report?.claimEvidence === undefined) {
        return report?.format === LEGACY_REPORT_FORMAT &&
            report?.claimEvidenceVersion === undefined &&
            report?.claimEvidenceSnapshot === undefined;
    }
    if (!Array.isArray(report.claimEvidence)) return false;
    if (
        report.taskId !== undefined &&
        (typeof report.taskId !== "string" || !report.taskId.trim())
    ) {
        return false;
    }
    if (
        report.format !== REPORT_FORMAT_V2 ||
        report.claimEvidenceVersion !== CLAIM_EVIDENCE_VERSION ||
        !report.claimEvidenceSnapshot ||
        typeof report.claimEvidenceSnapshot !== "object" ||
        Array.isArray(report.claimEvidenceSnapshot)
    ) {
        return false;
    }

    const sections = ["findings", "comparisons", "conclusions"];
    if (!sections.every(section => Array.isArray(report[section]))) return false;
    const expectedCount = sections.reduce((count, section) =>
        count + (Array.isArray(report[section]) ? report[section].length : 0), 0);
    if (report.claimEvidence.length !== expectedCount) return false;

    const claimIds = new Set();
    const bindings = new Set();
    const allowedFields = [
        "claimId",
        "claimText",
        "originalClaimText",
        "reportSection",
        "reportIndex",
        "validationStatus",
        "sourceUrls",
        "evidenceQuotes",
        "sourceAssessments"
    ];

    const snapshot = report.claimEvidenceSnapshot;
    if (
        Object.keys(snapshot).some(field => !["sources", "claimEvidenceHmac"].includes(field)) ||
        !Array.isArray(snapshot.sources) ||
        snapshot.sources.length > MAX_SNAPSHOT_SOURCES ||
        typeof snapshot.claimEvidenceHmac !== "string" ||
        !/^[a-f0-9]{64}$/.test(snapshot.claimEvidenceHmac)
    ) {
        return false;
    }

    if (new Set(snapshot.sources.map(source => source?.url)).size !== snapshot.sources.length) {
        return false;
    }

    const snapshotUrls = new Set();
    const validSnapshotSources = snapshot.sources.every(source =>
        source &&
        typeof source === "object" &&
        !Array.isArray(source) &&
        Object.keys(source).every(field =>
            ["url", "title", "provenance", "status", "qualityStatus", "textTruncated", "fragments"].includes(field)
        ) &&
        typeof source.url === "string" &&
        typeof source.title === "string" &&
        source.title.length <= 300 &&
        Array.isArray(source.provenance) &&
        source.provenance.length > 0 &&
        source.status === "retrieved" &&
        source.qualityStatus === "relevant" &&
        typeof source.textTruncated === "boolean" &&
        Array.isArray(source.fragments) &&
        source.fragments.length > 0 &&
        source.fragments.every(fragment =>
            fragment &&
            typeof fragment === "object" &&
            !Array.isArray(fragment) &&
            Object.keys(fragment).length === 1 &&
            typeof fragment.text === "string" &&
            fragment.text.trim() &&
            fragment.text.length <= MAX_SNAPSHOT_SOURCE_TEXT_CHARS
        ) &&
        normalizeReportSourceUrl(source.url) === source.url
    );
    if (!validSnapshotSources) return false;
    for (const source of snapshot.sources) {
        const provenanceUrls = new Set();
        const validProvenance = source.provenance.every(provenance =>
            provenance &&
            typeof provenance === "object" &&
            !Array.isArray(provenance) &&
            Object.keys(provenance).length === 2 &&
            typeof provenance.requestedUrl === "string" &&
            normalizeReportSourceUrl(provenance.requestedUrl) === provenance.requestedUrl &&
            Array.isArray(provenance.redirectChain) &&
            provenance.redirectChain.length > 0 &&
            provenance.redirectChain.length <= 4 &&
            provenance.redirectChain[0] === provenance.requestedUrl &&
            provenance.redirectChain[provenance.redirectChain.length - 1] === source.url &&
            provenance.redirectChain.every(url => normalizeReportSourceUrl(url) === url) &&
            new Set(provenance.redirectChain).size === provenance.redirectChain.length &&
            !provenanceUrls.has(provenance.requestedUrl) &&
            provenanceUrls.add(provenance.requestedUrl)
        );
        if (!validProvenance) return false;
    }
    if (Buffer.byteLength(JSON.stringify(snapshot), "utf8") > MAX_CLAIM_EVIDENCE_SNAPSHOT_BYTES) return false;
    snapshot.sources.forEach(source => snapshotUrls.add(source.url));

    const claimSourceUrls = new Set();
    const validClaims = report.claimEvidence.every(claim => {
        if (!claim || typeof claim !== "object" || Array.isArray(claim) ||
            Object.keys(claim).some(field => !allowedFields.includes(field)) ||
            typeof claim.claimId !== "string" || !claim.claimId.trim() ||
            claimIds.has(claim.claimId) ||
            !sections.includes(claim.reportSection) ||
            !Number.isInteger(claim.reportIndex) ||
            claim.reportIndex < 0 ||
            claim.reportIndex >= report[claim.reportSection].length ||
            claim.claimText !== report[claim.reportSection][claim.reportIndex] ||
            typeof claim.originalClaimText !== "string" || !claim.originalClaimText.trim() ||
            !CLAIM_VALIDATION_STATUSES.has(claim.validationStatus) ||
            claim.claimText !== renderVerifiedClaimText(claim.originalClaimText, claim.validationStatus) ||
            !Array.isArray(claim.sourceUrls) ||
            claim.sourceUrls.some(url => normalizeReportSourceUrl(url) !== url) ||
            new Set(claim.sourceUrls.map(normalizeReportSourceUrl)).size !== claim.sourceUrls.length ||
            !Array.isArray(claim.evidenceQuotes) ||
            claim.evidenceQuotes.some(evidenceQuote =>
                !evidenceQuote || typeof evidenceQuote !== "object" || Array.isArray(evidenceQuote) ||
                Object.keys(evidenceQuote).some(field => !["sourceUrl", "quote"].includes(field)) ||
                normalizeReportSourceUrl(evidenceQuote.sourceUrl) !== evidenceQuote.sourceUrl ||
                typeof evidenceQuote.quote !== "string" ||
                normalizedEvidenceText(evidenceQuote.quote).length < 12 ||
                !claim.sourceUrls.includes(evidenceQuote.sourceUrl)
            ) ||
            new Set(claim.evidenceQuotes.map(evidenceQuote =>
                `${evidenceQuote.sourceUrl}\u0000${normalizedEvidenceText(evidenceQuote.quote)}`
            )).size !== claim.evidenceQuotes.length ||
            !Array.isArray(claim.sourceAssessments) ||
            claim.sourceAssessments.length !== claim.sourceUrls.length ||
            claim.sourceAssessments.some(assessment =>
                !assessment ||
                typeof assessment !== "object" ||
                Array.isArray(assessment) ||
                Object.keys(assessment).some(field => !["sourceUrl", "status"].includes(field)) ||
                !claim.sourceUrls.includes(assessment.sourceUrl) ||
                !CLAIM_VALIDATION_STATUSES.has(assessment.status)
            ) ||
            new Set(claim.sourceAssessments.map(assessment => assessment.sourceUrl)).size !== claim.sourceAssessments.length) {
            return false;
        }

        const expectedStatus = deriveClaimValidationStatus(claim, snapshot.sources);
        if (claim.validationStatus !== expectedStatus) return false;

        claimIds.add(claim.claimId);
        const binding = `${claim.reportSection}\u0000${claim.reportIndex}`;
        if (bindings.has(binding)) return false;
        bindings.add(binding);

        claim.sourceUrls.forEach(url => claimSourceUrls.add(url));

        if (
            claim.sourceAssessments.some(assessment =>
                assessment.status !== "insufficient_evidence" &&
                !claim.evidenceQuotes.some(quote => quote.sourceUrl === assessment.sourceUrl)
            ) ||
            (
                claim.validationStatus === "supported" &&
                (claim.evidenceQuotes.length === 0 ||
                    claim.sourceAssessments.some(assessment => assessment.status !== "supported"))
            )
        ) {
            return false;
        }

        return true;
    });

    if (
        !validClaims ||
        snapshotUrls.size !== claimSourceUrls.size ||
        [...claimSourceUrls].some(url => !snapshotUrls.has(url))
    ) {
        return false;
    }

    const snapshotByUrl = new Map(snapshot.sources.map(source => [source.url, source]));
    for (const claim of report.claimEvidence) {
        for (const evidenceQuote of claim.evidenceQuotes) {
            const source = snapshotByUrl.get(evidenceQuote.sourceUrl);
            if (!source || !snapshotSourceContains(source, evidenceQuote.quote)) {
                return false;
            }
        }
    }

    const expectedMissing = buildClaimMissingInformation(report.claimEvidence);
    const missingInformation = report.missingInformation;
    if (
        report.summary !== buildVerifiedSummary(report.claimEvidence) ||
        !Array.isArray(missingInformation) ||
        !expectedMissing.every((item, index) => missingInformation[index] === item) ||
        missingInformation.length < expectedMissing.length ||
        missingInformation.length > expectedMissing.length + 1 ||
        (missingInformation.length === expectedMissing.length + 1 &&
            !isGeneratedCoverageGapNote(missingInformation[missingInformation.length - 1]))
    ) {
        return false;
    }

    try {
        const expected = Buffer.from(createClaimEvidenceHmac(report), "hex");
        const provided = Buffer.from(snapshot.claimEvidenceHmac, "hex");
        return expected.length === provided.length && timingSafeEqual(expected, provided);
    } catch {
        return false;
    }
}

function deriveClaimValidationStatus(claim, snapshotSources) {
    const byUrl = new Map(snapshotSources.map(source => [source.url, source]));
    const statuses = claim.sourceAssessments.map(assessment => assessment.status);

    if (statuses.includes("contradicted")) return "contradicted";
    if (statuses.length === 0) return "insufficient_evidence";
    if (
        statuses.every(status => status === "supported") &&
        claim.sourceUrls.every(url => byUrl.get(url)?.textTruncated !== true)
    ) {
        return "supported";
    }
    if (statuses.includes("partially_supported") || statuses.includes("supported")) {
        return "partially_supported";
    }
    return "insufficient_evidence";
}

function claimEvidenceUrlsMatchSteps(report, steps) {
    if (report?.claimEvidence === undefined) return true;

    const researchUrls = new Set();
    for (const step of steps || []) {
        if (step.toolName === "web_search" && Array.isArray(step.output?.results)) {
            for (const result of step.output.results) {
                if (typeof result?.url !== "string") continue;
                const url = normalizeReportSourceUrl(result.url);
                if (url) researchUrls.add(url);
            }
        } else if (step.toolName === "web_extract" && typeof step.output?.url === "string") {
            const url = normalizeReportSourceUrl(step.output.url);
            if (url) researchUrls.add(url);
        }
    }

    const snapshot = report.claimEvidenceSnapshot;
    if (!Array.isArray(snapshot?.sources)) return false;
    const sourceByUrl = new Map(snapshot.sources.map(source => [source.url, source]));

    return report.claimEvidence.every(claim =>
        claim.sourceUrls.every(url => sourceByUrl.has(url))
    ) && snapshot.sources.every(source =>
        Array.isArray(source?.provenance) &&
        source.provenance.length > 0 &&
        source.provenance.every(provenance =>
            typeof provenance?.requestedUrl === "string" &&
            researchUrls.has(provenance.requestedUrl)
        )
    );
}

function isUnboundLegacyReport(report) {
    return report?.format === LEGACY_REPORT_FORMAT ||
        (report?.format === REPORT_FORMAT_V2 && report.taskId === undefined);
}

function isValidFinalReport(report, steps, task) {
    if (!Array.isArray(steps) || steps.length === 0 ||
        ![LEGACY_REPORT_FORMAT, REPORT_FORMAT_V2].includes(report?.format) ||
        typeof report.summary !== "string" || !report.summary.trim() ||
        (task && isUnboundLegacyReport(report)) ||
        (report?.format === REPORT_FORMAT_V2 &&
            report.taskId !== undefined &&
            (!task || report.taskId !== task.id)) ||
        !Array.isArray(report.stepResults) || report.stepResults.length !== steps.length ||
        !["findings", "comparisons", "conclusions", "missingInformation"].every(field =>
            Array.isArray(report[field]) && report[field].every(item => typeof item === "string")
        ) || !hasSubstantiveResearchContent(report, task) ||
        !hasValidClaimEvidenceStructure(report) ||
        Buffer.byteLength(JSON.stringify(report), "utf8") > MAX_FINAL_REPORT_BYTES ||
        !claimEvidenceUrlsMatchSteps(report, steps)) {
        return false;
    }

    return steps.every((step, index) => {
        const reportStep = report.stepResults[index];
        if (
            step.status !== "completed" ||
            !hasUsableStepOutput(step.output, step.toolName) ||
            reportStep?.stepNumber !== step.stepNumber
        ) return false;

        // New reports store a digest instead of duplicating potentially large
        // step outputs. Continue accepting historical reports with embedded outputs.
        if (typeof reportStep.outputDigest === "string") {
            return /^[a-f0-9]{64}$/.test(reportStep.outputDigest) &&
                reportStep.outputDigest === createStepOutputDigest(step.output) &&
                !Object.hasOwn(reportStep, "output");
        }

        return hasUsableStepOutput(reportStep.output, step.toolName) &&
            isDeepStrictEqual(reportStep.output, step.output);
    });
}

function getCompletedTaskIntegrityError(task) {
    if (task?.status !== "completed") return null;
    if (!Array.isArray(task.steps) || task.steps.length === 0) {
        return "Completed task has no persisted execution steps.";
    }
    const incompleteStep = task.steps.find(step => step.status !== "completed");
    if (incompleteStep) {
        return `Completed task contains step ${incompleteStep.stepNumber} with status ${incompleteStep.status}.`;
    }
    const missingOutput = task.steps.find(step => !hasUsableStepOutput(step.output, step.toolName));
    if (missingOutput) {
        return `Completed task contains no usable output for step ${missingOutput.stepNumber}.`;
    }
    if (
        isUnboundLegacyReport(task.result) &&
        isValidFinalReport(task.result, task.steps)
    ) {
        return "Legacy final report is readable but is not bound to this task.";
    }
    if (!isValidFinalReport(task.result, task.steps, task)) {
        return "Completed task is missing a valid final report for all executed steps.";
    }
    return null;
}

module.exports = {
    hasUsableStepOutput,
    createStepOutputDigest,
    hasSubstantiveResearchContent,
    normalizeReportSourceUrl,
    assertClaimEvidenceSecret,
    createClaimEvidenceHmac,
    signFinalReport,
    REPORT_FORMAT_V2,
    CLAIM_EVIDENCE_VERSION,
    MAX_SNAPSHOT_SOURCES,
    MAX_SNAPSHOT_SOURCE_TEXT_CHARS,
    MAX_CLAIM_EVIDENCE_SNAPSHOT_BYTES,
    MAX_FINAL_REPORT_BYTES,
    CLAIM_VALIDATION_STATUSES,
    renderVerifiedClaimText,
    buildVerifiedSummary,
    buildClaimMissingInformation,
    isUnboundLegacyReport,
    hasValidClaimEvidenceStructure,
    claimEvidenceUrlsMatchSteps,
    isValidFinalReport,
    isGeneratedCoverageGapNote,
    getCompletedTaskIntegrityError
};
