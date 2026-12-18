const mammoth = require("mammoth");
const ExcelJS = require("exceljs-community");
const { PDFParse } = require("pdf-parse");
const { createWorker } = require("tesseract.js");

const MAX_UPLOAD_BYTES = 500 * 1024;
const MAX_EXTRACTED_CHARS = 20000;
const MAX_IMAGE_DIMENSION = 8000;
const MAX_IMAGE_PIXELS = 40_000_000;
const TEXT_EXTENSIONS = new Set([".txt", ".md", ".csv", ".json"]);
const IMAGE_MIME_TYPES = Object.freeze({
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp"
});

let ocrWorkerPromise = null;
let ocrQueue = Promise.resolve();

async function recognizeImageBuffer(buffer) {
    const run = async () => {
        if (!ocrWorkerPromise) {
            const pendingWorker = createWorker(["eng", "nld"], 1, { logger: () => {} });
            ocrWorkerPromise = pendingWorker;
            pendingWorker.catch(() => {
                if (ocrWorkerPromise === pendingWorker) ocrWorkerPromise = null;
            });
        }
        const worker = await ocrWorkerPromise;
        const result = await worker.recognize(buffer);
        return result?.data?.text || "";
    };

    const result = ocrQueue.then(run, run);
    ocrQueue = result.then(() => undefined, () => undefined);
    return result;
}

function readJpegDimensions(buffer) {
    let offset = 2;
    const startOfFrameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

    while (offset + 3 < buffer.length) {
        if (buffer[offset] !== 0xff) {
            offset += 1;
            continue;
        }
        while (buffer[offset] === 0xff) offset += 1;
        const marker = buffer[offset];
        offset += 1;
        if (marker === 0xd9 || marker === 0xda) break;
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        if (offset + 2 > buffer.length) break;

        const segmentLength = buffer.readUInt16BE(offset);
        if (segmentLength < 2 || offset + segmentLength > buffer.length) break;
        if (startOfFrameMarkers.has(marker)) {
            if (segmentLength < 7) break;
            return {
                width: buffer.readUInt16BE(offset + 5),
                height: buffer.readUInt16BE(offset + 3)
            };
        }
        offset += segmentLength;
    }
    throw new TypeError("Image content does not match its file extension or is damaged.");
}

function readWebpDimensions(buffer) {
    if (buffer.length >= 30 && buffer.toString("ascii", 12, 16) === "VP8X") {
        return {
            width: 1 + buffer.readUIntLE(24, 3),
            height: 1 + buffer.readUIntLE(27, 3)
        };
    }
    if (buffer.length >= 25 && buffer.toString("ascii", 12, 16) === "VP8L" && buffer[20] === 0x2f) {
        return {
            width: 1 + buffer[21] + ((buffer[22] & 0x3f) << 8),
            height: 1 + ((buffer[22] & 0xc0) >> 6) + (buffer[23] << 2) + ((buffer[24] & 0x0f) << 10)
        };
    }
    if (buffer.length >= 30 && buffer.toString("ascii", 12, 16) === "VP8 " &&
        buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
        return {
            width: buffer.readUInt16LE(26) & 0x3fff,
            height: buffer.readUInt16LE(28) & 0x3fff
        };
    }
    throw new TypeError("Image content does not match its file extension or is damaged.");
}

function validateImageSignature(buffer, extension) {
    const valid = extension === ".png"
        ? buffer.length >= 24 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : extension === ".jpg" || extension === ".jpeg"
            ? buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
            : extension === ".webp"
                ? buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP"
                : false;

    if (!valid) throw new TypeError("Image content does not match its file extension or is damaged.");

    const dimensions = extension === ".png"
        ? { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
        : extension === ".jpg" || extension === ".jpeg"
            ? readJpegDimensions(buffer)
            : readWebpDimensions(buffer);
    const { width, height } = dimensions;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
        throw new TypeError("Image dimensions are invalid or the image is damaged.");
    }
    if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION || width * height > MAX_IMAGE_PIXELS) {
        throw new TypeError("Image dimensions exceed the supported limit of 8,000 pixels per side or 40 megapixels.");
    }
    return dimensions;
}

function getExtension(name) {
    const cleanName = String(name || "").trim().replace(/\\/g, "/").split("/").pop();
    return cleanName.includes(".") ? cleanName.slice(cleanName.lastIndexOf(".")).toLowerCase() : "";
}

function normalizeExtractedText(value) {
    return String(value || "")
        .replace(/\u0000/g, "")
        .replace(/\r\n?/g, "\n")
        .replace(/[\t ]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

function decodeUpload(input) {
    if (typeof input.contentBase64 !== "string" || !input.contentBase64.trim()) {
        throw new TypeError("Upload content is missing.");
    }
    const encoded = input.contentBase64.trim();
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
        throw new TypeError("Uploaded file encoding is invalid.");
    }
    const buffer = Buffer.from(encoded, "base64");
    if (!buffer.length || buffer.length > MAX_UPLOAD_BYTES) {
        throw new TypeError("Each uploaded file must be smaller than 500 KB.");
    }
    return buffer;
}

function createTaskDocumentExtractor({ recognizeImage = recognizeImageBuffer } = {}) {
    if (typeof recognizeImage !== "function") throw new TypeError("An image recognition function is required.");

    return async function extractTaskAttachment(input = {}) {
    const extension = getExtension(input.name);
    const allowed = new Set([...TEXT_EXTENSIONS, ".pdf", ".docx", ".xlsx", ...Object.keys(IMAGE_MIME_TYPES)]);
    if (!allowed.has(extension)) {
        throw new TypeError("Supported formats: TXT, Markdown, CSV, JSON, PDF, DOCX, XLSX, JPG, PNG and WebP.");
    }

    let text;
    if (TEXT_EXTENSIONS.has(extension)) {
        text = typeof input.content === "string" ? input.content : decodeUpload(input).toString("utf8");
    } else {
        const buffer = decodeUpload(input);
        if (Object.hasOwn(IMAGE_MIME_TYPES, extension)) {
            validateImageSignature(buffer, extension);
            text = await recognizeImage(buffer);
        } else if (extension === ".pdf") {
            const parser = new PDFParse({ data: buffer });
            try {
                const result = await parser.getText();
                text = result.text;
            } finally {
                await parser.destroy();
            }
        } else if (extension === ".docx") {
            const result = await mammoth.extractRawText({ buffer });
            text = result.value;
        } else if (extension === ".xlsx") {
            const workbook = new ExcelJS.Workbook();
            await workbook.xlsx.load(buffer);
            const lines = [];
            workbook.eachSheet(worksheet => {
                lines.push(`Sheet: ${worksheet.name}`);
                worksheet.eachRow({ includeEmpty: false }, row => {
                    lines.push(row.values.slice(1).map(value => {
                        if (value == null) return "";
                        if (typeof value === "object") {
                            if (Array.isArray(value.richText)) return value.richText.map(part => part.text).join("");
                            if (value.text) return String(value.text);
                            if (value.result != null) return String(value.result);
                        }
                        return String(value);
                    }).join(" | "));
                });
            });
            text = lines.join("\n");
        }
    }

    const extracted = normalizeExtractedText(text);
    if (!extracted) throw new TypeError("No readable text could be extracted from this file.");
    if (extracted.length > MAX_EXTRACTED_CHARS) throw new TypeError("Extracted document text exceeds 20,000 characters.");
    return {
        name: input.name,
        content: extracted,
        contentType: IMAGE_MIME_TYPES[extension] || input.contentType || "application/octet-stream"
    };
    };
}

const extractTaskAttachment = createTaskDocumentExtractor();

module.exports = {
    extractTaskAttachment,
    createTaskDocumentExtractor,
    getExtension,
    MAX_UPLOAD_BYTES,
    MAX_EXTRACTED_CHARS,
    MAX_IMAGE_DIMENSION,
    MAX_IMAGE_PIXELS,
    IMAGE_MIME_TYPES,
    validateImageSignature
};
