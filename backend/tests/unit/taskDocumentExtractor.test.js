const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const ExcelJS = require("exceljs-community");
const {
    extractTaskAttachment,
    MAX_EXTRACTED_CHARS,
    MAX_UPLOAD_BYTES,
    createTaskDocumentExtractor
} = require("../../src/services/taskDocumentExtractor");

function encoded(value) {
    return Buffer.from(value).toString("base64");
}

function makePng(width = 1, height = 1) {
    const buffer = Buffer.alloc(24);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buffer);
    buffer.writeUInt32BE(width, 16);
    buffer.writeUInt32BE(height, 20);
    return buffer;
}

function makeJpeg(width = 1, height = 1) {
    const buffer = Buffer.alloc(23);
    buffer.set([0xff, 0xd8, 0xff, 0xc0]);
    buffer.writeUInt16BE(17, 4);
    buffer[6] = 8;
    buffer.writeUInt16BE(height, 7);
    buffer.writeUInt16BE(width, 9);
    return buffer;
}

function makeWebp(width = 1, height = 1) {
    const buffer = Buffer.alloc(30);
    buffer.write("RIFF", 0, "ascii");
    buffer.writeUInt32LE(22, 4);
    buffer.write("WEBPVP8X", 8, "ascii");
    buffer.writeUIntLE(width - 1, 24, 3);
    buffer.writeUIntLE(height - 1, 27, 3);
    return buffer;
}

function crc32(buffer) {
    let crc = 0xffffffff;
    for (const byte of buffer) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) {
            crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const [name, value] of Object.entries(entries)) {
        const nameBuffer = Buffer.from(name);
        const source = Buffer.from(value);
        const compressed = zlib.deflateRawSync(source);
        const crc = crc32(source);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0, 6);
        local.writeUInt16LE(8, 8);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(source.length, 22);
        local.writeUInt16LE(nameBuffer.length, 26);
        local.writeUInt16LE(0, 28);
        localParts.push(local, nameBuffer, compressed);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0, 8);
        central.writeUInt16LE(8, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(source.length, 24);
        central.writeUInt16LE(nameBuffer.length, 28);
        central.writeUInt16LE(0, 30);
        central.writeUInt16LE(0, 32);
        central.writeUInt32LE(0, 38);
        central.writeUInt32LE(offset, 42);
        centralParts.push(central, nameBuffer);

        offset += local.length + nameBuffer.length + compressed.length;
    }

    const centralDirectory = Buffer.concat(centralParts);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Object.keys(entries).length, 8);
    end.writeUInt16LE(Object.keys(entries).length, 10);
    end.writeUInt32LE(centralDirectory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...localParts, centralDirectory, end]);
}

function makeDocx() {
    return makeZip({
        "[Content_Types].xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
            '</Types>',
        "_rels/.rels": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
            '</Relationships>',
        "word/document.xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
            '<w:body><w:p><w:r><w:t>Valid Word document text</w:t></w:r></w:p><w:sectPr/></w:body>' +
            '</w:document>'
    });
}

function makePdf() {
    const stream = "BT /F1 18 Tf 50 750 Td (Valid PDF document text) Tj ET";
    const objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        "<< /Length " + Buffer.byteLength(stream) + " >>\nstream\n" + stream + "\nendstream"
    ];
    let pdf = "%PDF-1.4\n";
    const offsets = [0];
    objects.forEach((object, index) => {
        offsets.push(Buffer.byteLength(pdf));
        pdf += (index + 1) + " 0 obj\n" + object + "\nendobj\n";
    });
    const xrefOffset = Buffer.byteLength(pdf);
    pdf += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
    for (const offset of offsets.slice(1)) {
        pdf += String(offset).padStart(10, "0") + " 00000 n \n";
    }
    pdf += "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xrefOffset + "\n%%EOF";
    return Buffer.from(pdf);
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

test("extracts readable text from a valid PDF", async () => {
    const result = await extractTaskAttachment({
        name: "sample.pdf",
        contentBase64: encoded(makePdf())
    });
    assert.match(result.content, /Valid PDF document text/);
});

test("extracts readable text from a valid DOCX", async () => {
    const result = await extractTaskAttachment({
        name: "sample.docx",
        contentBase64: encoded(makeDocx())
    });
    assert.match(result.content, /Valid Word document text/);
});

test("extracts worksheet names and cell values from a valid XLSX", async () => {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet("Research");
    worksheet.addRow(["Platform", "Score"]);
    worksheet.addRow(["Example marketplace", 9]);
    const buffer = await workbook.xlsx.writeBuffer();

    const result = await extractTaskAttachment({
        name: "sample.xlsx",
        contentBase64: encoded(buffer)
    });
    assert.match(result.content, /Sheet: Research/);
    assert.match(result.content, /Example marketplace \| 9/);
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


test("extracts OCR text from supported image formats", async () => {
    const cases = [
        ["scan.jpg", makeJpeg()],
        ["scan.jpeg", makeJpeg()],
        ["scan.png", makePng()],
        ["scan.webp", makeWebp()]
    ];
    const seen = [];
    const extract = createTaskDocumentExtractor({
        recognizeImage: async buffer => {
            seen.push(buffer);
            return "  OCR extracted text\r\nfrom image  ";
        }
    });

    for (const [name, buffer] of cases) {
        const result = await extract({ name, contentBase64: encoded(buffer) });
        assert.equal(result.content, "OCR extracted text\nfrom image");
        assert.match(result.contentType, /^image\//);
    }
    assert.equal(seen.length, cases.length);
});

test("rejects image data whose signature does not match the extension", async () => {
    const extract = createTaskDocumentExtractor({ recognizeImage: async () => "should not run" });
    await assert.rejects(
        extract({ name: "fake.png", contentBase64: encoded("not an image") }),
        /does not match/
    );
});

test("rejects images when OCR returns no readable text", async () => {
    const extract = createTaskDocumentExtractor({ recognizeImage: async () => "  \n " });
    await assert.rejects(
        extract({ name: "blank.png", contentBase64: encoded(makePng()) }),
        /No readable text/
    );
});

test("rejects image OCR output beyond the extraction limit", async () => {
    const extract = createTaskDocumentExtractor({
        recognizeImage: async () => "x".repeat(MAX_EXTRACTED_CHARS + 1)
    });
    await assert.rejects(
        extract({ name: "large.jpg", contentBase64: encoded(makeJpeg()) }),
        /exceeds 20,000 characters/
    );
});

test("rejects images exceeding the maximum width or height before OCR", async () => {
    let ocrCalled = false;
    const extract = createTaskDocumentExtractor({
        recognizeImage: async () => {
            ocrCalled = true;
            return "should not run";
        }
    });
    await assert.rejects(
        extract({ name: "wide.png", contentBase64: encoded(makePng(8001, 1)) }),
        /dimensions exceed the supported limit/
    );
    assert.equal(ocrCalled, false);
});

test("rejects images exceeding the 40 megapixel limit before OCR", async () => {
    let ocrCalled = false;
    const extract = createTaskDocumentExtractor({
        recognizeImage: async () => {
            ocrCalled = true;
            return "should not run";
        }
    });
    await assert.rejects(
        extract({ name: "huge.webp", contentBase64: encoded(makeWebp(8000, 5001)) }),
        /dimensions exceed the supported limit/
    );
    assert.equal(ocrCalled, false);
});

test("rejects image files with missing or malformed dimension headers", async () => {
    const extract = createTaskDocumentExtractor({ recognizeImage: async () => "should not run" });
    await assert.rejects(
        extract({ name: "truncated.jpg", contentBase64: encoded(Buffer.from([0xff, 0xd8, 0xff, 0xc0])) }),
        /does not match/
    );
    await assert.rejects(
        extract({ name: "invalid.png", contentBase64: encoded(makePng(0, 10)) }),
        /dimensions are invalid/
    );
});
