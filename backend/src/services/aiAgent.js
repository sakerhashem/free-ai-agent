
const { getAvailableModels } = require("./modelCache");
const getBenchmarkRanking = require("./benchmarkRanking");
const getAggregatedBenchmarks = require("./benchmarkAggregation");
const classifyTask = require("./taskClassifier");
const sendToModel = require("./modelClient");
const selectModels = require("./modelSelection");
const { markModelFailure, isModelInCooldown, getModelCooldownRemainingMs, clearModelCooldown } = require("./modelCooldown");
const { logger } = require("./logger");
const validateAgentMessages = require("./validateAgentMessages");
const { getHttpStatus, getRetryAfterMs, classifyExternalError } = require("./retryPolicy");

function modelConfigurationKey(provider, modelId) {
    if (typeof provider !== "string" || typeof modelId !== "string") return null;
    return `${provider.trim().toLowerCase()}\\u0000${modelId.trim().toLowerCase()}`;
}

function filterExcludedModelConfigurations(models, excludedConfigurations = []) {
    const excluded = new Set(
        Array.isArray(excludedConfigurations)
            ? excludedConfigurations.filter(value => typeof value === "string")
            : []
    );
    return models.filter(model =>
        !excluded.has(modelConfigurationKey(model.provider, model.id))
    );
}

function modelMeetsContextRequirement(model, requiredContextTokens) {
    if (requiredContextTokens === undefined) return true;
    if (!Number.isSafeInteger(requiredContextTokens) || requiredContextTokens <= 0) return false;
    const contextLength = Number(model?.contextLength ?? model?.contextWindow);
    return Number.isSafeInteger(contextLength) && contextLength >= requiredContextTokens;
}

async function runModelFallback({
    sortedModels,
    messages,
    modelOptions = {},
    send = sendToModel,
    isInCooldown = isModelInCooldown,
    getCooldownRemaining = getModelCooldownRemainingMs,
    clearCooldown = clearModelCooldown,
    markFailure = markModelFailure,
    loggerInstance = logger
}) {
    const errors = [];
    const cooldownDelays = [];

    for (const model of sortedModels) {
        if (modelOptions.signal?.aborted) {
            throw modelOptions.signal.reason || new Error("Model request was cancelled.");
        }
        if (isInCooldown(model)) {
            const remainingMs = getCooldownRemaining(model);
            if (Number.isFinite(remainingMs) && remainingMs > 0) cooldownDelays.push(remainingMs);
            loggerInstance.debug("Skipping model in cooldown", { provider: model.provider, model: model.id, retryAfterMs: remainingMs });
            continue;
        }

        try {
            loggerInstance.info("Trying model", { provider: model.provider, model: model.id });
            const answer = await send(model, messages, modelOptions);
            clearCooldown(model);
            loggerInstance.info("Model response succeeded", { provider: model.provider, model: model.id });
            return { model, answer, errors };
        } catch (error) {
            if (modelOptions.signal?.aborted) {
                throw modelOptions.signal.reason || error;
            }
            const errorMessage = error.response?.data?.error?.message || error.message;
            loggerInstance.error("Model request failed", {
                provider: model.provider,
                model: model.id,
                httpStatus: error.status ?? error.response?.status ?? null,
                errorCategory: error.errorCategory || null,
                service: error.service || model.provider,
                error
            });
            markFailure(model, error);
            const classification = classifyExternalError(error);
            errors.push({
                provider: model.provider,
                model: model.id,
                error: errorMessage,
                httpStatus: getHttpStatus(error),
                errorCategory: classification.category,
                retryAfterMs: getRetryAfterMs(error)
            });
        }
    }

    return { model: null, answer: null, errors, cooldownRetryAfterMs: cooldownDelays.length ? Math.min(...cooldownDelays) : null };
}

// Centrale AI-agent
async function askAgent(messages, modelOptions = {}) {
    if (!Array.isArray(messages) || messages.length === 0) {
        throw new Error("Conversation messages are required");
    }

    if (messages.length > 50) {
        throw new Error("Conversation cannot contain more than 50 messages");
    }

    validateAgentMessages(messages);
    if (modelOptions.signal?.aborted) {
        throw modelOptions.signal.reason || new Error("Model request was cancelled.");
    }

    // Beschikbare gratis modellen ophalen
    const models = await getAvailableModels();
    if (modelOptions.signal?.aborted) {
        throw modelOptions.signal.reason || new Error("Model request was cancelled.");
    }

    const hasContextRequirement = modelOptions.requiredContextTokens !== undefined;
    const availableModels = filterExcludedModelConfigurations(
        models.filter(model =>
            model.available === true &&
            model.pricingStatus === "free" &&
            modelMeetsContextRequirement(model, modelOptions.requiredContextTokens)
        ),
        modelOptions.excludedModelConfigurations
    );

    const taskType = classifyTask(messages);

    logger.info("Task classified", { taskType });

    // Beste model ophalen via historische benchmarkresultaten
    const benchmarks = await getAggregatedBenchmarks();
    if (modelOptions.signal?.aborted) {
        throw modelOptions.signal.reason || new Error("Model request was cancelled.");
    }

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
        if (Array.isArray(modelOptions.excludedModelConfigurations) &&
            modelOptions.excludedModelConfigurations.length > 0) {
            const error = new Error("No alternate free model is currently available for claim verification.");
            error.errorCategory = "transient";
            error.service = "claim_verification_alternate_model";
            error.retryAfterMs = 30000;
            throw error;
        }
        if (hasContextRequirement) {
            const error = new Error("No available free model has enough context for complete claim verification.");
            error.errorCategory = "permanent";
            error.service = "claim_verification";
            throw error;
        }
        throw new Error("No available free model found");
    }

    const { model, answer, errors, cooldownRetryAfterMs } = await runModelFallback({ sortedModels, messages, modelOptions });

    if (model) {
        return { success: true, provider: model.provider, model: model.id, taskType, answer };
    }

    if (errors.length === 0) {
        const failure = new Error("All available free models are temporarily unavailable. Please try again later.");
        failure.errorCategory = "transient";
        failure.service = "model_provider_cooldown";
        failure.retryAfterMs = Number.isFinite(cooldownRetryAfterMs) ? cooldownRetryAfterMs : 30000;
        throw failure;
    }

    const failure = new Error(`All available models failed: ${JSON.stringify(errors)}`);
    const rateLimitFailures = errors.filter(error => error.errorCategory === "rate_limited");
    if (rateLimitFailures.length > 0) {
        failure.errorCategory = "rate_limited";
        failure.status = 429;
        failure.service = rateLimitFailures.map(error => error.provider).join(", ");
        failure.retryAfterMs = Math.max(...rateLimitFailures.map(error => error.retryAfterMs || 0));
    }
    throw failure;
}

module.exports = askAgent;
module.exports.runModelFallback = runModelFallback;
module.exports.modelMeetsContextRequirement = modelMeetsContextRequirement;
module.exports.modelConfigurationKey = modelConfigurationKey;
module.exports.filterExcludedModelConfigurations = filterExcludedModelConfigurations;
