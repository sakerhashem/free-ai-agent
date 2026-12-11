
const {
    markModelFailure,
    isModelInCooldown,
    clearModelCooldown
} = require("../../src/services/modelCooldown");

const model = {
    provider: "Groq",
    id: "openai/gpt-oss-20b"
};

async function main() {
    console.log("Initial state:", isModelInCooldown(model));

    const error = {
        response: {
            status: 503
        }
    };

    // Gebruik 500 ms in plaats van 2 minuten
    markModelFailure(model, error, 500);

    console.log("After temporary failure:", isModelInCooldown(model));

    // Wacht totdat de cooldown verlopen is
    await new Promise(resolve => setTimeout(resolve, 600));

    console.log("After cooldown expires:", isModelInCooldown(model));
}

main().catch(console.error);
