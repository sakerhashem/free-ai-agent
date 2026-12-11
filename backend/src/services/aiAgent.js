
const { getAvailableModels } = require("./modelCache");
const getBenchmarkRanking = require("./benchmarkRanking");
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
    const ranking = await getBenchmarkRanking(taskType);

    let sortedModels = [];

    if (ranking.length > 0) {
        console.log("Using historical benchmark ranking");

        // Modellen rangschikken volgens benchmarkresultaten
        const rankedModels = ranking
            .map(result =>
                availableModels.find(model =>
                    model.provider === result.provider &&
                    model.id === result.model
                )
            )
            .filter(Boolean);

        const rankedModelIds = new Set(
            rankedModels.map(model => `${model.provider}:${model.id}`)
        );

        // Overige beschikbare modellen als fallback toevoegen
        const remainingModels = availableModels.filter(model =>
            !rankedModelIds.has(`${model.provider}:${model.id}`)
        );

        sortedModels = [
            ...rankedModels,
            ...remainingModels
        ];

    } else {
        console.log("No historical ranking available; using available models");

        sortedModels = availableModels;
    }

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
