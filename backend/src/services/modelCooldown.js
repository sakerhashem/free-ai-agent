const { logger } = require("./logger");

const cooldowns = new Map();

const COOLDOWN_DURATION = 2 * 60 * 1000;

function getModelKey(model) {
    return `${model.provider}:${model.id}`;
}

function isTemporaryError(error) {
    const status = error.status ?? error.response?.status;

    // Tijdelijke HTTP-fouten
    if (
        [408, 425, 429].includes(status) ||
        (typeof status === "number" && status >= 500)
    ) {
        return true;
    }

    // Tijdelijke netwerk- en timeoutfouten
    const temporaryCodes = [
        "ECONNABORTED",
        "ETIMEDOUT",
        "ECONNRESET",
        "ECONNREFUSED",
        "EAI_AGAIN"
    ];

    return temporaryCodes.includes(error.code);
}

function markModelFailure(model, error, cooldownDuration = COOLDOWN_DURATION) {
    if (!isTemporaryError(error)) {
        return;
    }

    const key = getModelKey(model);
    const expiresAt = Date.now() + cooldownDuration;

    cooldowns.set(key, expiresAt);

    logger.warn("Model temporarily blocked", {
        model: key,
        cooldownSeconds: Math.round(cooldownDuration / 1000)
    });
}

function isModelInCooldown(model) {
    const key = getModelKey(model);
    const expiresAt = cooldowns.get(key);

    if (!expiresAt) {
        return false;
    }

    if (Date.now() >= expiresAt) {
        cooldowns.delete(key);
        return false;
    }

    return true;
}

function clearModelCooldown(model) {
    cooldowns.delete(getModelKey(model));
}

module.exports = {
    markModelFailure,
    isModelInCooldown,
    clearModelCooldown
};
