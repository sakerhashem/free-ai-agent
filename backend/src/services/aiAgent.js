

const { getAvailableModels } = require("../services/modelCache");
const selectBestModel = require("./selectBestModel");
const classifyTask = require("./taskClassifier");
const sendToModel = require("./modelClient");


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

    const taskType = classifyTask(messages);

    console.log(`Task classified as: ${taskType}`);

    // Beste model selecteren
    const bestModel = selectBestModel(models, taskType);

    if (!bestModel) {
        throw new Error("No available free model found");
    }

    // Beste model eerst, daarna de andere beschikbare modellen
    const remainingModels = models.filter(
        model =>
            model.provider !== bestModel.provider ||
            model.id !== bestModel.id
    );

    const sortedModels = [
        bestModel,
        ...remainingModels.filter(model => model.available === true)
    ];

    const errors = [];

    // Modellen proberen totdat er een geldig antwoord komt
    for (const model of sortedModels) {
        try {
            console.log(`Trying ${model.provider}: ${model.id}`);

            const answer = await sendToModel(model, messages);

            console.log(
                `Successful response from ${model.provider}: ${model.id}`
            );

            return {
                success: true,
                provider: model.provider,
                model: model.id,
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

            errors.push({
                provider: model.provider,
                model: model.id,
                error: errorMessage
            });
        }
    }

    throw new Error(
        `All available models failed: ${JSON.stringify(errors)}`
    );
}


module.exports = askAgent;
