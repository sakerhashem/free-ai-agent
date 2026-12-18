const { logger } = require("./logger");
const { calculateRetryDelay, classifyExternalError, getHttpStatus, getRetryAfterMs } = require("./retryPolicy");

const cooldowns = new Map();

const COOLDOWN_DURATION = 2 * 60 * 1000;
const RATE_LIMIT_COOLDOWN_BASE_MS = 30 * 1000;
const RATE_LIMIT_COOLDOWN_MAX_MS = 5 * 60 * 1000;

function getModelKey(model) {
    return `${model.provider}:${model.id}`;
}

function markModelFailure(model, error, cooldownDuration = COOLDOWN_DURATION) {
    const classification = classifyExternalError(error);
    if (!classification.retryable) {
        return;
    }

    const rateLimited = getHttpStatus(error) === 429;
    const key = rateLimited ? `${model.provider}:*` : getModelKey(model);
    const retryAfterMs = getRetryAfterMs(error);
    const durationMs = rateLimited
        ? calculateRetryDelay({
            attempt: 1,
            retryAfterMs,
            baseDelayMs: RATE_LIMIT_COOLDOWN_BASE_MS,
            maxDelayMs: RATE_LIMIT_COOLDOWN_MAX_MS
        })
        : cooldownDuration;
    const expiresAt = Date.now() + durationMs;

    cooldowns.set(key, expiresAt);

    logger.warn("Model provider temporarily unavailable", {
        provider: model.provider,
        model: model.id,
        httpStatus: getHttpStatus(error),
        errorCategory: classification.category,
        retryAfterMs,
        retryDelayMs: durationMs
    });
}

function getModelCooldownRemainingMs(model, now = Date.now()) {
    const providerKey = `${model.provider}:*`;
    const key = getModelKey(model);
    const expiresAt = Math.max(cooldowns.get(providerKey) || 0, cooldowns.get(key) || 0);
    if (!expiresAt) return 0;
    if (now >= expiresAt) {
        cooldowns.delete(key);
        cooldowns.delete(providerKey);
        return 0;
    }
    return expiresAt - now;
}

function isModelInCooldown(model) {
    return getModelCooldownRemainingMs(model) > 0;
}

function clearModelCooldown(model) {
    cooldowns.delete(getModelKey(model));
    cooldowns.delete(`${model.provider}:*`);
}

module.exports = {
    markModelFailure,
    isModelInCooldown,
    getModelCooldownRemainingMs,
    clearModelCooldown
};
