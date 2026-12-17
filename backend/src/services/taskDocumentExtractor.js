const mammoth = require("mammoth");
const ExcelJS = require("exceljs-community");
const { PDFParse } = require("pdf-parse");

const MAX_UPLOAD_BYTES = 500 * 1024;
const MAX_EXTRACTED_CHARS = 20000;
const TEXT_EXTENSIONS = new Set([".txt", ".md", ".csv", ".json"]);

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
        .trim()
        .slice(0, MAX_EXTRACTED_CHARS);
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

async function extractTaskAttachment(input = {}) {
    const extension = getExtension(input.name);
    const allowed = new Set([...TEXT_EXTENSIONS, ".pdf", ".docx", ".xlsx"]);
    if (!allowed.has(extension)) {
        throw new TypeError("Supported formats: TXT, Markdown, CSV, JSON, PDF, DOCX and XLSX. Images are not supported yet.");
    }

    let text;
    if (TEXT_EXTENSIONS.has(extension)) {
        text = typeof input.content === "string" ? input.content : decodeUpload(input).toString("utf8");
    } else {
        const buffer = decodeUpload(input);
        if (extension === ".pdf") {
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
    return { name: input.name, content: extracted, contentType: input.contentType || "application/octet-stream" };
}

module.exports = { extractTaskAttachment, getExtension, MAX_UPLOAD_BYTES, MAX_EXTRACTED_CHARS };
