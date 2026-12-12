
const { getAvailableModels } = require("./modelCache");
const getBenchmarkRanking = require("./benchmarkRanking");
const getAggregatedBenchmarks = require("./benchmarkAggregation");
const classifyTask = require("./taskClassifier");
const sendToModel = require("./modelClient");
const { markModelFailure, isModelInCooldown, clearModelCooldown } = require("./modelCooldown");

// Centrale AI-agent
async function askAgent(messages) {
    if (!Array.isArray(messages) || messages.length === 0) {
        throw new Error("Conversation messages are required");
    }

    const validMessages = messages.every(message =>
        message &&
        ["user", "assistant"].includes(message.role) &&
        typeof message.content === "string" &&
        message.content.trim().length > 0
    );

    if (!validMessages) {
        throw new Error("Invalid conversation messages");
    }

    // Beschikbare gratis modellen ophalen
    const models = await getAvailableModels();

    const availableModels = models.filter(model =>
        model.available === true &&
        model.pricingStatus === "free"
    );

    const taskType = classifyTask(messages);

    console.log(`Task classified as: ${taskType}`);

    // Beste model ophalen via historische benchmarkresultaten
    const benchmarks = await getAggregatedBenchmarks();

    const ranking = await getBenchmarkRanking(
        taskType,
        async () => benchmarks
    );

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
    const recentLimitedModels = [];
    const unknownModels = [];
    const outdatedRankedModels = [];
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
        } else if (benchmark.benchmarkAgeInDays <= 14) {
            if (rankedModel) {
                recentRankedModels.push({
                    model,
                    score: rankedModel.overallScore
                });
            } else {
                recentLimitedModels.push(model);
            }
        } else {
            if (rankedModel) {
                outdatedRankedModels.push({
                    model,
                    score: rankedModel.overallScore
                });
            } else {
                outdatedLimitedModels.push(model);
            }
        }
    }

    recentRankedModels.sort((a, b) => b.score - a.score);
    outdatedRankedModels.sort((a, b) => b.score - a.score);

    const sortedModels = [
        ...recentRankedModels.map(item => item.model),
        ...recentLimitedModels,
        ...unknownModels,
        ...outdatedRankedModels.map(item => item.model),
        ...outdatedLimitedModels
    ];

    console.log("Model selection:", {
        recentRanked: recentRankedModels.length,
        recentLimited: recentLimitedModels.length,
        unknown: unknownModels.length,
        outdatedRanked: outdatedRankedModels.length,
        outdatedLimited: outdatedLimitedModels.length
    });

    if (sortedModels.length === 0) {
        throw new Error("No available free model found");
    }

    const errors = [];

    // Modellen proberen totdat er een geldig antwoord komt
    for (const model of sortedModels) {
        if (isModelInCooldown(model)) {
            console.log(
                `Skipping model in cooldown: ${model.provider}: ${model.id}`
            );

            continue;
        }

        try {
            console.log(`Trying ${model.provider}: ${model.id}`);

            const answer = await sendToModel(model, messages);

            clearModelCooldown(model);

            console.log(
                `Successful response from ${model.provider}: ${model.id}`
            );

            return {
                success: true,
                provider: model.provider,
                model: model.id,
                taskType,
                answer
            };

        } catch (error) {
            const errorMessage =
                error.response?.data?.error?.message ||
                error.message;

            console.error(
                `Model failed (${model.provider}):`,
                errorMessage
            );

            markModelFailure(model, error);

            errors.push({
                provider: model.provider,
                model: model.id,
                error: errorMessage
            });
        }
    }

    if (errors.length === 0) {
        throw new Error(
            "All available free models are temporarily unavailable. Please try again later."
        );
    }

    throw new Error(
        `All available models failed: ${JSON.stringify(errors)}`
    );
}

module.exports = askAgent;
