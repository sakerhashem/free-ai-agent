
const axios = require("axios");

const PROVIDER_TIMEOUT = 30000;

async function postProviderRequest(provider, url, data, config = {}) {
    try {
        const response = await axios.post(url, data, {
            timeout: PROVIDER_TIMEOUT,
            ...config
        });

        return response.data;
    } catch (error) {
        const status = error.response?.status;

        const providerError = new Error(
            `${provider} request failed: ${
                status
                    ? `HTTP ${status}`
                    : error.code === "ECONNABORTED"
                        ? "Request timed out"
                        : "Connection error"
            }`
        );

        providerError.provider = provider;
        providerError.status = status ?? null;
        providerError.code = error.code ?? null;

        throw providerError;
    }
}

module.exports = postProviderRequest;
