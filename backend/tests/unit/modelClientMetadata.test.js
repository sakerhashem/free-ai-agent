const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const sendToModel = require("../../src/services/modelClient");

test("report requests can receive finish metadata while default model responses remain strings", async () => {
    const originalPost = axios.post;
    const originalKey = process.env.GROQ_API_KEY;
    process.env.GROQ_API_KEY = "unit-test-placeholder";
    axios.post = async () => ({ data: { choices: [{ finish_reason: "length", message: { content: "{}" } }] } });
    try {
        const model = { provider: "Groq", id: "metadata-test-model" };
        const messages = [{ role: "user", content: "report evidence" }];
        const defaultAnswer = await sendToModel(model, messages);
        const withMetadata = await sendToModel(model, messages, { includeResponseMetadata: true, maxTokens: 4096 });
        assert.equal(defaultAnswer, "{}");
        assert.deepEqual(withMetadata, { text: "{}", finishReason: "length" });
    } finally {
        axios.post = originalPost;
        if (originalKey === undefined) delete process.env.GROQ_API_KEY;
        else process.env.GROQ_API_KEY = originalKey;
    }
});

test("sends provider-enforced JSON mode and returns finish metadata for verifier requests", async () => {
    const originalPost = axios.post;
    const originalKey = process.env.GROQ_API_KEY;
    process.env.GROQ_API_KEY = "unit-test-placeholder";
    const jsonText = JSON.stringify({ claims: [] });
    let requestBody;
    axios.post = async (_url, body) => {
        requestBody = body;
        return { data: { choices: [{ finish_reason: "stop", message: { content: jsonText } }] } };
    };
    try {
        const answer = await sendToModel(
            { provider: "Groq", id: "json-mode-test-model" },
            [{ role: "user", content: "Return a JSON object." }],
            {
                responseFormat: "json_object",
                includeResponseMetadata: true,
                maxTokens: 2048
            }
        );
        assert.deepEqual(requestBody.response_format, { type: "json_object" });
        assert.deepEqual(answer, { text: jsonText, finishReason: "stop" });
    } finally {
        axios.post = originalPost;
        if (originalKey === undefined) delete process.env.GROQ_API_KEY;
        else process.env.GROQ_API_KEY = originalKey;
    }
});
