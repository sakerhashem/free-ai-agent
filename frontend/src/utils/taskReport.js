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