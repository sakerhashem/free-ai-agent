const test = require("node:test");
const assert = require("node:assert/strict");
const {
    extractTaskAttachment,
    MAX_EXTRACTED_CHARS,
    MAX_UPLOAD_BYTES
} = require("../../src/services/taskDocumentExtractor");

function encoded(value) {
    return Buffer.from(value).toString("base64");
}

test("extracts and normalizes a text attachment", async () => {
    const result = await extractTaskAttachment({
        name: "notes.txt",
        content: "  First line\r\n\r\n\r\nSecond line  "
    });

    assert.equal(result.content, "First line\n\nSecond line");
    assert.equal(result.name, "notes.txt");
});

test("rejects text attachments that exceed the extraction limit instead of truncating them", async () => {
    const content = "x".repeat(MAX_EXTRACTED_CHARS + 1);

    await assert.rejects(
        extractTaskAttachment({ name: "large.txt", content }),
        /exceeds 20,000 characters/
    );
});

test("accepts a base64 encoded text attachment", async () => {
    const result = await extractTaskAttachment({
        name: "notes.md",
        contentBase64: encoded("# Task notes")
    });

    assert.equal(result.content, "# Task notes");
});

test("rejects malformed base64 input", async () => {
    await assert.rejects(
        extractTaskAttachment({ name: "notes.pdf", contentBase64: "%%%not-base64%%%" }),
        /encoding is invalid/
    );
});

test("rejects empty and oversized encoded uploads", async () => {
    await assert.rejects(
        extractTaskAttachment({ name: "notes.pdf", contentBase64: "" }),
        /content is missing/
    );

    await assert.rejects(
        extractTaskAttachment({
            name: "notes.pdf",
            contentBase64: encoded(Buffer.alloc(MAX_UPLOAD_BYTES + 1, 1))
        }),
        /smaller than 500 KB/
    );
});

test("rejects damaged PDF, DOCX and XLSX documents", async () => {
    for (const name of ["damaged.pdf", "damaged.docx", "damaged.xlsx"]) {
        await assert.rejects(
            extractTaskAttachment({ name, contentBase64: encoded("not a valid document") })
        );
    }
});

test("rejects files that contain no readable text", async () => {
    await assert.rejects(
        extractTaskAttachment({ name: "empty.txt", content: " \n\t " }),
        /No readable text/
    );
});
