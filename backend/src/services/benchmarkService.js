const sendToModel = require("./modelClient");

async function benchmarkModel(model, testCase) {
    const startTime = Date.now();

    try {
        const answer = await sendToModel(model, [
            {
                role: "user",
                content: testCase.prompt
            }
        ]);

        const responseTime = Date.now() - startTime;

        return {
            provider: model.provider,
            model: model.id,
            category: testCase.category,
            success: true,
            responseTime,
            answer
        };

    } catch (error) {
        return {
            provider: model.provider,
            model: model.id,
            category: testCase.category,
            success: false,
            responseTime: Date.now() - startTime,
            error: error.message,
            errorDetails: error.response?.data || null
        };
    }
}

module.exports = benchmarkModel;