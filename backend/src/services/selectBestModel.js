
const getModelScore = require("./modelProfiles");

function selectBestModel(models, taskType = "general") {
    // Alleen gratis en beschikbare modellen
    const availableModels = models.filter(model =>
        model.available === true &&
        model.pricingStatus === "free"
    );

    if (availableModels.length === 0) {
        return null;
    }

    // Eerst sorteren op geschiktheid voor de taak,
    // daarna op contextlengte.
    const sortedModels = availableModels.sort((a, b) => {
        const scoreDifference =
            getModelScore(b, taskType) - getModelScore(a, taskType);

        if (scoreDifference !== 0) {
            return scoreDifference;
        }

        return (b.contextLength || 0) - (a.contextLength || 0);
    });

    return sortedModels[0];
}

module.exports = selectBestModel;
