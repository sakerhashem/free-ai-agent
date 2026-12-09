
const getAllModels = require("./modelDiscovery");
const filterFreeModels = require("./freeModelFilter");
const checkModelHealth = require("./modelHealthCheck");

async function checkFreeModels() {
    // Alle modellen ophalen
    const allModels = await getAllModels();

    // Alleen gratis modellen selecteren
    const freeModels = filterFreeModels(allModels);

    const results = [];

    // Modellen één voor één controleren
    for (const model of freeModels) {
        const result = await checkModelHealth(model);

        results.push({
            ...model,
            available: result.available,
            status: result.status,
            error: result.error || null
        });
    }

    return results;
}

module.exports = checkFreeModels;
