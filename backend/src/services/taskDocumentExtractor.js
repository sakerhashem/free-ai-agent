const mammoth = require("mammoth");
const ExcelJS = require("exceljs-community");
const { PDFParse } = require("pdf-parse");
const { createWorker } = require("tesseract.js");

const MAX_UPLOAD_BYTES = 500 * 1024;
const MAX_EXTRACTED_CHARS = 20000;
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

function validateImageSignature(buffer, extension) {
    const valid = extension === ".png"
        ? buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : extension === ".jpg" || extension === ".jpeg"
            ? buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
            : extension === ".webp"
                ? buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP"
                : false;

    if (!valid) throw new TypeError("Image content does not match its file extension or is damaged.");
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
    IMAGE_MIME_TYPES,
    validateImageSignature
};
