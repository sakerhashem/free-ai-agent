
function filterFreeModels(models) {
    return models.filter(
        model => model.pricingStatus === "free"
    );
}

module.exports = filterFreeModels;
