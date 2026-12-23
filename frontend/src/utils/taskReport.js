const LEGACY_REPORT_FORMAT = "task-final-report-v1";
const VERIFIED_REPORT_FORMAT = "task-final-report-v2";

export function getRenderableTaskReport(task) {
    const report = task?.result;
    const verified = task?.integrity?.valid === true;
    const legacyUnverified =
        task?.integrity?.valid === false &&
        task?.integrity?.status === "legacy-unverified";

    if (!report || typeof report !== "object") return null;

    // Historical v1 reports remain readable, but are never treated as verified.
    if (report.format === LEGACY_REPORT_FORMAT) {
        return verified || legacyUnverified ? report : null;
    }

    // V2 reports require valid backend integrity without exceptions.
    if (
        report.format === VERIFIED_REPORT_FORMAT &&
        verified &&
        report.claimEvidenceVersion === 2 &&
        Array.isArray(report.claimEvidence) &&
        report.claimEvidenceSnapshot &&
        typeof report.claimEvidenceSnapshot === "object" &&
        Array.isArray(report.claimEvidenceSnapshot.sources) &&
        typeof report.claimEvidenceSnapshot.claimEvidenceHmac === "string" &&
        /^[a-f0-9]{64}$/.test(report.claimEvidenceSnapshot.claimEvidenceHmac)
    ) {
        return report;
    }

    return null;
}

export function getReportClaim(report, section, index) {
    if (!Array.isArray(report?.claimEvidence)) return null;

    return report.claimEvidence.find(claim =>
        claim?.reportSection === section &&
        claim?.reportIndex === index
    ) || null;
}

export function safeSourceUrl(value) {
    if (typeof value !== "string") return null;

    try {
        const url = new URL(value);

        return ["http:", "https:"].includes(url.protocol) &&
            !url.username &&
            !url.password
            ? url.toString()
            : null;
    } catch {
        return null;
    }
}

export function buildTaskReportMarkdown(report, taskTitle = "Research report") {
    if (!report || typeof report !== "object" || Array.isArray(report)) return "";

    const lines = [
        `# ${String(taskTitle || "Research report").replace(/[\r\n]+/g, " ").trim() || "Research report"}`,
        "",
        "## Summary",
        typeof report.summary === "string" ? report.summary.trim() : "No summary available.",
        ""
    ];

    if (report.reportType === "software_execution") {
        lines.push(
            "## Execution record",
            "",
            "This is a summary of persisted OpenHands workspace outputs, not independent verification of the resulting code, repository state, or test coverage.",
            ""
        );
        const steps = Array.isArray(report.stepResults) ? report.stepResults : [];
        if (steps.length) {
            steps.forEach((step, index) => {
                const number = Number.isInteger(step?.stepNumber) ? step.stepNumber : index + 1;
                const title = typeof step?.title === "string" && step.title.trim()
                    ? step.title.trim().replace(/[\\r\\n]+/g, " ")
                    : "Workspace operation";
                const tool = typeof step?.toolName === "string" && step.toolName.trim()
                    ? ` (${step.toolName.replaceAll("_", " ")})`
                    : "";
                lines.push(`${number}. ${title}${tool}`);
            });
            lines.push("");
        }
    }

    const sections = [
        ["findings", "Findings"],
        ["comparisons", "Comparisons"],
        ["conclusions", "Conclusions"]
    ];

    for (const [key, heading] of sections) {
        const items = Array.isArray(report[key])
            ? report[key].filter(item => typeof item === "string" && item.trim())
            : [];
        if (items.length === 0) continue;
        lines.push(`## ${heading}`, "");
        items.forEach((item, index) => {
            lines.push(`${index + 1}. ${item.trim()}`);
            const claim = Array.isArray(report.claimEvidence)
                ? report.claimEvidence.find(entry =>
                    entry?.reportSection === key && entry?.reportIndex === index
                )
                : null;
            if (claim) {
                lines.push(`   - Evidence status: ${String(claim.validationStatus || "not specified").replaceAll("_", " ")}`);
                for (const evidence of Array.isArray(claim.evidenceQuotes) ? claim.evidenceQuotes : []) {
                    if (typeof evidence?.quote === "string" && evidence.quote.trim()) {
                        lines.push(`   - Evidence quote: “${evidence.quote.trim().replace(/[\r\n]+/g, " ")}”`);
                    }
                }
                for (const source of Array.isArray(claim.sourceUrls) ? claim.sourceUrls : []) {
                    const safe = safeSourceUrl(source);
                    if (safe) lines.push(`   - Source: ${safe}`);
                }
            }
            lines.push("");
        });
    }

    const missing = Array.isArray(report.missingInformation)
        ? report.missingInformation.filter(item => typeof item === "string" && item.trim())
        : [];
    if (missing.length) {
        lines.push("## Missing information", "", ...missing.map(item => `- ${item.trim()}`), "");
    }

    const sources = new Set();
    for (const claim of Array.isArray(report.claimEvidence) ? report.claimEvidence : []) {
        for (const source of Array.isArray(claim?.sourceUrls) ? claim.sourceUrls : []) {
            const safe = safeSourceUrl(source);
            if (safe) sources.add(safe);
        }
    }
    for (const source of Array.isArray(report.claimEvidenceSnapshot?.sources)
        ? report.claimEvidenceSnapshot.sources
        : []) {
        const safe = safeSourceUrl(source?.url);
        if (safe) sources.add(safe);
    }

    if (sources.size) {
        lines.push("## Sources", "", ...[...sources].map(source => `- ${source}`), "");
    }

    lines.push("---", "", "Exported from Free AI Agent.");
    return lines.join("\n");
}
