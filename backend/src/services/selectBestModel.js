
function selectBestModel(models) {
    // Alleen gratis en beschikbare modellen
    const availableModels = models.filter(model =>
        model.available === true &&
        model.pricingStatus === "free"
    );

    if (availableModels.length === 0) {
        return null;
    }

    // Sorteer op contextlengte, van hoog naar laag
    const sortedModels = availableModels.sort((a, b) => {
        return (b.contextLength || 0) -
               (a.contextLength || 0);
    });

    return sortedModels[0];
}

module.exports = selectBestModel;
