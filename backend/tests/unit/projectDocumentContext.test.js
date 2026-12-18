const test = require("node:test");
const assert = require("node:assert/strict");
const { buildProjectDocumentContext } = require("../../src/services/projectDocumentContext");

test("includes bounded project documents as reference context", () => {
    const context = buildProjectDocumentContext({ documents: [
        { name: "requirements.md", content: "The agent must preserve project decisions." },
        { name: "notes.txt", content: "Use official sources." }
    ] });
    assert.match(context, /requirements\.md/);
    assert.match(context, /preserve project decisions/);
    assert.match(context, /notes\.txt/);
});

test("bounds document count and total context size", () => {
    const documents = Array.from({ length: 12 }, (_, index) => ({ name: `doc-${index}.txt`, content: "x".repeat(2000) }));
    const context = buildProjectDocumentContext({ documents }, { maxChars: 1000, maxDocuments: 2 });
    assert.ok(context.length <= 1000);
    assert.match(context, /doc-0/);
    assert.match(context, /doc-1/);
    assert.doesNotMatch(context, /doc-2/);
});
