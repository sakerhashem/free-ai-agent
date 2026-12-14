const createServiceRequestGate = require("./serviceRequestGate");

const providerGates = new Map();

function getProviderRequestGate(provider) {
    if (typeof provider !== "string" || !provider.trim()) {
        throw new TypeError("A provider name is required.");
    }
    if (!providerGates.has(provider)) {
        providerGates.set(provider, createServiceRequestGate({
            baseDelayMs: 30000,
            maxDelayMs: 300000
        }));
    }
    return providerGates.get(provider);
}

module.exports = getProviderRequestGate;
module.exports.getProviderRequestGate = getProviderRequestGate;
