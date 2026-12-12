
function selectModels({
    availableModels = [],
    benchmarks = [],
    ranking = [],
    taskType,
    confidenceThreshold = 50,
    maxBenchmarkAgeInDays = 14
} = {}) {
    // Invalid input should never crash model selection.
    if (!Array.isArray(availableModels)) availableModels = [];
    if (!Array.isArray(benchmarks)) benchmarks = [];
    if (!Array.isArray(ranking)) ranking = [];

    if (
        !Number.isFinite(confidenceThreshold) ||
        confidenceThreshold < 0 ||
        confidenceThreshold > 100
    ) {
        confidenceThreshold = 50;
    }

    if (
        !Number.isFinite(maxBenchmarkAgeInDays) ||
        maxBenchmarkAgeInDays < 0
    ) {
        maxBenchmarkAgeInDays = 14;
    }

    const validModels = availableModels.filter(model =>
        model &&
        typeof model.provider === "string" &&
        model.provider.trim() !== "" &&
        typeof model.id === "string" &&
        model.id.trim() !== ""
    );

    // Keep the freshest valid benchmark for each provider/model pair.
    const benchmarkMap = new Map();

    for (const benchmark of benchmarks) {
        if (
            !benchmark ||
            typeof benchmark.provider !== "string" ||
            benchmark.provider.trim() === "" ||
            typeof benchmark.model !== "string" ||
            benchmark.model.trim() === "" ||
            benchmark.category !== taskType ||
            !Number.isFinite(benchmark.benchmarkAgeInDays) ||
            benchmark.benchmarkAgeInDays < 0
        ) {
            continue;
        }

        const key = `${benchmark.provider}:${benchmark.model}`;
        const existing = benchmarkMap.get(key);

        if (
            !existing ||
            benchmark.benchmarkAgeInDays < existing.benchmarkAgeInDays
        ) {
            benchmarkMap.set(key, benchmark);
        }
    }

    // Keep the strongest valid ranking for each provider/model pair.
    const rankingMap = new Map();

    for (const result of ranking) {
        if (
            !result ||
            typeof result.provider !== "string" ||
            result.provider.trim() === "" ||
            typeof result.model !== "string" ||
            result.model.trim() === "" ||
            !Number.isFinite(result.overallScore) ||
            result.overallScore < 0 ||
            result.overallScore > 100 ||
            !Number.isFinite(result.confidenceScore) ||
            result.confidenceScore < 0 ||
            result.confidenceScore > 100 ||
            !Number.isFinite(result.reliabilityScore) ||
            result.reliabilityScore < 0 ||
            result.reliabilityScore > 100
        ) {
            continue;
        }

        const key = `${result.provider}:${result.model}`;
        const existing = rankingMap.get(key);

        if (
            !existing ||
            result.overallScore > existing.overallScore ||
            (
                result.overallScore === existing.overallScore &&
                result.confidenceScore > existing.confidenceScore
            )
        ) {
            rankingMap.set(key, result);
        }
    }

    const recentRankedModels = [];
    const recentLowConfidenceModels = [];
    const recentLimitedModels = [];
    const unknownModels = [];

    const outdatedRankedModels = [];
    const outdatedLowConfidenceModels = [];
    const outdatedLimitedModels = [];

    for (const model of validModels) {
        const key = `${model.provider}:${model.id}`;
        const benchmark = benchmarkMap.get(key);
        const rankedModel = rankingMap.get(key);

        if (!benchmark) {
            unknownModels.push(model);
            continue;
        }

        const isRecent =
            benchmark.benchmarkAgeInDays <= maxBenchmarkAgeInDays;

        if (!rankedModel) {
            if (isRecent) recentLimitedModels.push(model);
            else outdatedLimitedModels.push(model);

            continue;
        }

        const rankedEntry = {
            model,
            score: rankedModel.overallScore,
            confidence: rankedModel.confidenceScore
        };

        if (isRecent) {
            if (rankedModel.confidenceScore >= confidenceThreshold) {
                recentRankedModels.push(rankedEntry);
            } else {
                recentLowConfidenceModels.push(rankedEntry);
            }
        } else {
            if (rankedModel.confidenceScore >= confidenceThreshold) {
                outdatedRankedModels.push(rankedEntry);
            } else {
                outdatedLowConfidenceModels.push(rankedEntry);
            }
        }
    }

    const sortRankedModels = (a, b) =>
        b.score - a.score || b.confidence - a.confidence;

    recentRankedModels.sort(sortRankedModels);
    recentLowConfidenceModels.sort(sortRankedModels);
    outdatedRankedModels.sort(sortRankedModels);
    outdatedLowConfidenceModels.sort(sortRankedModels);

    const sortedModels = [
        ...recentRankedModels.map(item => item.model),
        ...recentLowConfidenceModels.map(item => item.model),
        ...recentLimitedModels,
        ...unknownModels,
        ...outdatedRankedModels.map(item => item.model),
        ...outdatedLowConfidenceModels.map(item => item.model),
        ...outdatedLimitedModels
    ];

    const selectionStats = {
        recentRanked: recentRankedModels.length,
        recentLowConfidence: recentLowConfidenceModels.length,
        recentLimited: recentLimitedModels.length,
        unknown: unknownModels.length,
        outdatedRanked: outdatedRankedModels.length,
        outdatedLowConfidence: outdatedLowConfidenceModels.length,
        outdatedLimited: outdatedLimitedModels.length
    };

    return { sortedModels, selectionStats };
}

module.exports = selectModels;
