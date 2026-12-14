
const axios = require("axios");
const getProviderRequestGate = require("./providerRequestGate");
const { classifyExternalError, getRetryAfterMs } = require("./retryPolicy");

const PROVIDER_TIMEOUT = 30000;

async function postProviderRequest(provider, url, data, config = {}) {
    try {
        const response = await getProviderRequestGate(provider).run(() => axios.post(url, data, {
            timeout: PROVIDER_TIMEOUT,
            ...config
        }));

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
        providerError.service = provider;
        providerError.status = status ?? null;
        providerError.code = error.code ?? null;
        providerError.retryAfterMs = getRetryAfterMs(error);
        providerError.errorCategory = classifyExternalError(error).category;

        throw providerError;
    }
}

module.exports = postProviderRequest;
