
const NON_CHAT_MODELS = [
    /^google\/lyria-/i,
    /^scaledown\/toolcall/i
];

function filterFreeModels(models) {
    return models.filter(model =>
        model.pricingStatus === "free" &&
        !NON_CHAT_MODELS.some(pattern =>
            pattern.test(model.id || "")
        )
    );
}

module.exports = filterFreeModels;
