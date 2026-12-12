
function selectModels({
    availableModels,
    benchmarks,
    ranking,
    taskType,
    confidenceThreshold = 50
}) {
    const benchmarkMap = new Map(
        benchmarks
            .filter(result =>
                result.category === taskType &&
                Number.isFinite(result.benchmarkAgeInDays) &&
                result.benchmarkAgeInDays >= 0
            )
            .map(result => [
                `${result.provider}:${result.model}`,
                result
            ])
    );

    const recentRankedModels = [];
    const recentLowConfidenceModels = [];
    const recentLimitedModels = [];

    const unknownModels = [];

    const outdatedRankedModels = [];
    const outdatedLowConfidenceModels = [];
    const outdatedLimitedModels = [];

    for (const model of availableModels) {
        const key = `${model.provider}:${model.id}`;
        const benchmark = benchmarkMap.get(key);

        const rankedModel = ranking.find(result =>
            result.provider === model.provider &&
            result.model === model.id &&
            Number.isFinite(result.overallScore) &&
            Number.isFinite(result.confidenceScore) &&
            Number.isFinite(result.reliabilityScore) &&
            result.confidenceScore >= 0 &&
            result.confidenceScore <= 100 &&
            result.reliabilityScore >= 0 &&
            result.reliabilityScore <= 100
        );

        if (!benchmark) {
            unknownModels.push(model);
            continue;
        }

        const isRecent = benchmark.benchmarkAgeInDays <= 14;

        if (!rankedModel) {
            if (isRecent) {
                recentLimitedModels.push(model);
            } else {
                outdatedLimitedModels.push(model);
            }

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

    return {
        sortedModels,
        selectionStats
    };
}

module.exports = selectModels;
