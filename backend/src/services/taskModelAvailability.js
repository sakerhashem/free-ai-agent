
const { getAvailableModels } = require("./modelCache");
const { isModelInCooldown } = require("./modelCooldown");

async function hasUsableFreeModel() {
    const models = await getAvailableModels();

    return Array.isArray(models) && models.some(model =>
        model.available === true &&
        model.pricingStatus === "free" &&
        !isModelInCooldown(model)
    );
}

module.exports = hasUsableFreeModel;
