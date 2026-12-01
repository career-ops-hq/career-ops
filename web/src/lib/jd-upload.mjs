// Add job → Paste text → Choose file (#7854): which files the upload takes and
// how its answer reads. Browser-safe, no Node built-ins: the form checks a file
// here before sending it, and the route checks it again with the same rules.
// The extraction itself is server-only, in jd-extract.mjs.

import { validateJdText } from "./jd-source.mjs";

/** The `accept` list for the file input. A hint to the picker, not a check. */
export const JD_UPLOAD_ACCEPT = ".pdf,.docx,.md,.markdown,.txt";

/**
 * Largest file taken: 10 MB, as the messages say. A text-layer posting is
 * kilobytes. Decimal, not 10 MiB, so the whole multipart body stays under the
 * 10 MiB that Next's proxy buffers (proxyClientMaxBodySize): a body past that
 * reaches the route cut short, and would read as a damaged upload.
 */
export const MAX_JD_UPLOAD_BYTES = 10_000_000;

/** @type {Record<string, "pdf" | "docx" | "text">} */
const FORMATS = { ".pdf": "pdf", ".docx": "docx", ".md": "text", ".markdown": "text", ".txt": "text" };

/** Formats people do send, refused with their own way out rather than misread. */
const REFUSED = {
  ".doc": "Old Word .doc files can't be read reliably. Save it as .docx or PDF, or paste the text.",
  ".rtf": "RTF isn't supported. Save it as .docx or PDF, or paste the text.",
  ".odt": "OpenDocument .odt isn't supported. Save it as .docx or PDF, or paste the text.",
  ".pages": "Apple Pages files aren't supported. Export to PDF or Word, or paste the text.",
};

/**
 * Lowercase extension including the dot, or "" when the name has none.
 * @param {string} filename
 */
export function extensionOf(filename) {
  const name = String(filename ?? "");
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

/**
 * The reader a file name selects, or null for anything this upload refuses.
 * @param {string} filename
 * @returns {"pdf" | "docx" | "text" | null}
 */
export function jdUploadFormat(filename) {
  const ext = extensionOf(filename);
  return Object.hasOwn(FORMATS, ext) ? FORMATS[ext] : null;
}

/**
 * Why this file is refused before anything reads it, or null when it may be sent.
 * @param {{ name: string, size: number }} file
 * @returns {string | null}
 */
export function jdUploadError(file) {
  const ext = extensionOf(file?.name);
  if (Object.hasOwn(REFUSED, ext)) return REFUSED[ext];
  if (!jdUploadFormat(file?.name)) return "Choose a PDF, Word (.docx), Markdown or text file, or paste the text.";
  if (!file.size) return "That file is empty. Choose the job description itself.";
  if (file.size > MAX_JD_UPLOAD_BYTES) return "That file is larger than 10 MB. Choose the job description itself, or paste the text.";
  return null;
}

/**
 * The extract route's answer, read defensively.
 * @param {unknown} data
 * @returns {{ ok: true, text: string } | { ok: false, message: string }}
 */
export function readExtractResult(data) {
  const body = /** @type {{ text?: unknown, error?: unknown } | null} */ (data && typeof data === "object" ? data : null);
  if (body && typeof body.text === "string" && body.text.trim()) return { ok: true, text: body.text };
  const message = body && typeof body.error === "string" && body.error ? body.error : "Could not read that file. Paste the posting text instead.";
  return { ok: false, message };
}

/**
 * How long the form waits for /api/jd/extract, from sending the file to the
 * last byte of the answer. The route's slowest reader is a PDF, whose child
 * process is killed at 20 s (PDF_TIMEOUT_MS in jd-extract.mjs), so this leaves
 * room for the upload itself. Past it the request is aborted, which also ends
 * a body that stopped arriving, and the form unlocks.
 */
export const JD_EXTRACT_TIMEOUT_MS = 60_000;

const EXTRACT_TIMED_OUT = "Reading that file took too long. Paste the posting text instead.";
const EXTRACT_UNREACHABLE = "Could not reach career-ops to read that file.";

/**
 * Sends one file to /api/jd/extract and reads the answer, within a deadline.
 * Never throws: a timeout, a network failure and a refusal are each a message.
 * @param {Blob} file
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [options]  Test seams.
 * @returns {Promise<{ ok: true, text: string } | { ok: false, message: string }>}
 */
export async function requestJdExtract(file, { fetchImpl = globalThis.fetch, timeoutMs = JD_EXTRACT_TIMEOUT_MS } = {}) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const form = new FormData();
    form.append("file", file);
    const res = await fetchImpl("/api/jd/extract", { method: "POST", body: form, signal: abort.signal });
    // The signal also ends the body: an abort here rejects res.json().
    const data = await res.json().catch(() => null);
    if (abort.signal.aborted) return { ok: false, message: EXTRACT_TIMED_OUT };
    return readExtractResult(data);
  } catch {
    return { ok: false, message: abort.signal.aborted ? EXTRACT_TIMED_OUT : EXTRACT_UNREACHABLE };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A file name fit for a status line: no folders, at most 60 characters.
 * @param {string} name
 */
export function shortFileName(name) {
  const base = String(name ?? "").split(/[\\/]/).pop() || "the file";
  return base.length > 60 ? `${base.slice(0, 57)}…` : base;
}

/**
 * What the form says once a file's text is in the box. Text too short to save
 * stays in the box, so the user can see what was read, and is flagged at once
 * rather than on Add to pipeline.
 * @param {{ name: string, text: string, replaced: boolean }} args
 * @returns {{ error: boolean, message: string }}
 */
export function uploadedTextStatus({ name, text, replaced }) {
  const file = shortFileName(name);
  const length = String(text ?? "").replace(/\r\n?/g, "\n").trim().length;
  const checked = validateJdText(text);
  if (!checked.ok) {
    return { error: true, message: `Read only ${length.toLocaleString("en-US")} characters from ${file}, too few for a job description. Check the file, or paste the whole posting.` };
  }
  const replacing = replaced ? ", replacing the text that was here" : "";
  return { error: false, message: `Read ${length.toLocaleString("en-US")} characters from ${file}${replacing}. Check the text, then Add to pipeline or Evaluate.` };
}
