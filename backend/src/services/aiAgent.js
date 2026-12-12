
const { getAvailableModels } = require("./modelCache");
const getBenchmarkRanking = require("./benchmarkRanking");
const getAggregatedBenchmarks = require("./benchmarkAggregation");
const classifyTask = require("./taskClassifier");
const sendToModel = require("./modelClient");
const selectModels = require("./modelSelection");
const { markModelFailure, isModelInCooldown, clearModelCooldown } = require("./modelCooldown");
const { logger } = require("./logger");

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

    logger.info("Task classified", { taskType });

    // Beste model ophalen via historische benchmarkresultaten
    const benchmarks = await getAggregatedBenchmarks();

    const ranking = await getBenchmarkRanking(
        taskType,
        async () => benchmarks
    );

    const { sortedModels, selectionStats } = selectModels({
        availableModels,
        benchmarks,
        ranking,
        taskType
    });

    logger.debug("Model selection completed", { selectionStats });

    if (sortedModels.length === 0) {
        throw new Error("No available free model found");
    }

    const errors = [];

    // Modellen proberen totdat er een geldig antwoord komt
    for (const model of sortedModels) {
        if (isModelInCooldown(model)) {
            logger.debug("Skipping model in cooldown", { provider: model.provider, model: model.id });
            continue;
        }

        try {
            logger.info("Trying model", { provider: model.provider, model: model.id });

            const answer = await sendToModel(model, messages);

            clearModelCooldown(model);

            logger.info("Model response succeeded", { provider: model.provider, model: model.id });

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

            logger.error("Model request failed", { provider: model.provider, model: model.id, error });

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
