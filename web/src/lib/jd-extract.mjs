/**
 * jd-extract.mjs — plain text out of an uploaded job description file (#7854).
 *
 * Add job → Paste text → Choose file reads a posting that arrived as a file: a
 * recruiter's PDF, a DOCX from a referral, a .md or .txt someone saved. The
 * text it returns goes into the Paste text box for the user to check, and from
 * there through the same capture as pasted text. Nothing here writes a file,
 * and nothing in the document is run.
 *
 *   .pdf        pdf.js, the reader the CV upload already uses (pdf-text.mjs),
 *               so there is no external tool to be missing. It runs in a child
 *               Node process (web/scripts/jd-pdf-text.mjs) with a capped heap,
 *               killed past a time limit: pdf.js parses on the thread that
 *               calls it, so only a separate process can be stopped mid-parse.
 *               Page count and text length are capped too.
 *   .docx       A central-directory ZIP reader for the one entry that holds the
 *               text, word/document.xml, and a WordprocessingML text reader.
 *               Node's zlib inflates it, with the output capped before and
 *               while it is inflated. Nothing else in the archive is opened,
 *               and no entry is ever written to disk, so entry paths, links
 *               and macros are never acted on.
 *   .md / .txt  Strict UTF-8, refused when it decodes to binary.
 *
 * Everything else is refused by jd-upload.mjs before it gets here.
 *
 * Adapted from the reader in #3770 by Eli Robinson. The review findings fixed
 * here: numeric entities outside Unicode threw a RangeError; a deflate bomb
 * inflated without a limit; XML was decoded before its size was checked; PDF
 * extraction needed pdftotext on PATH; and the entry point could throw.
 *
 * Server-only: node:zlib and node:child_process. Plain .mjs so `node --test`
 * drives it directly.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { resolveCodeRoot } from "./core/code-root.mjs";
import { extractPdfText } from "./pdf-text.mjs";
import { MAX_JD_CHARS } from "./jd-source.mjs";
import { jdUploadError, jdUploadFormat } from "./jd-upload.mjs";

/** word/document.xml larger than this is not a job description. */
export const MAX_DOCX_XML_BYTES = 8 * 1024 * 1024;
/** A .docx has a few dozen entries; a central directory past this is refused. */
export const MAX_ZIP_ENTRIES = 5_000;
/** The CV upload's page cap. A posting is a few pages. */
export const MAX_PDF_PAGES = 30;
/** pdf.js is given this long before its process is killed and the upload refused. */
export const PDF_TIMEOUT_MS = 20_000;
/** The PDF reader's heap, in MiB: a hostile file runs out here, not in the server. */
export const PDF_HEAP_MB = 256;

const PASTE = "Paste the posting text instead.";
const TOO_LONG = `That file holds more than ${MAX_JD_CHARS.toLocaleString("en-US")} characters of text, too long to store as one job description. Paste just the posting.`;

/** @typedef {{ ok: true, text: string } | { ok: false, error: string }} Extracted */

/** @param {string} error @returns {{ ok: false, error: string }} */
const fail = (error) => ({ ok: false, error });

/* ── ZIP ──────────────────────────────────────────────────────────────────── */

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

/**
 * Whether the end record at `at` points to a directory that is there: one to
 * MAX_ZIP_ENTRIES records, each starting with its signature, that fill the
 * directory exactly and end before the record. Layout only; what the records
 * say is checked once a candidate is chosen. Each candidate walks at most
 * MAX_ZIP_ENTRIES records.
 *
 * @param {Buffer} buf
 * @param {number} at
 */
function directoryFits(buf, at) {
  const total = buf.readUInt16LE(at + 10);
  const start = buf.readUInt32LE(at + 16);
  const end = start + buf.readUInt32LE(at + 12);
  if (total === 0 || total > MAX_ZIP_ENTRIES || end > at) return false;
  let p = start;
  for (let n = 0; n < total; n++) {
    if (p + 46 > end || buf.readUInt32LE(p) !== CEN_SIG) return false;
    p += 46 + buf.readUInt16LE(p + 28) + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return p === end;
}

/**
 * @typedef {{ ok: true, data: Buffer }
 *   | { ok: false, reason: "not-zip" | "missing" | "encrypted" | "too-large" | "unsupported" | "corrupt" }} ZipRead
 */

/**
 * Read one named entry out of a ZIP archive held in memory.
 *
 * Goes through the central directory, the archive's own index, because a local
 * header may carry zeroed sizes (streamed ZIPs, which Word writes). Every
 * offset is bounds-checked against the buffer before it is read. The entry is
 * refused, never guessed at, when it is:
 *   - encrypted, ZIP64, or compressed with anything but stored or deflate;
 *   - named twice in the directory, so two readers could see different text;
 *   - declared larger than `maxBytes` (checked before inflating), or inflates
 *     past its declared size (inflateRawSync stops at maxOutputLength);
 *   - a different file in its local header than in the directory;
 *   - failing its CRC-32.
 *
 * @param {Uint8Array} bytes
 * @param {string} wanted  Entry name, e.g. "word/document.xml".
 * @param {{ maxBytes?: number }} [options]
 * @returns {ZipRead}
 */
export function readZipEntry(bytes, wanted, { maxBytes = MAX_DOCX_XML_BYTES } = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 22) return { ok: false, reason: "not-zip" };
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // The EOCD is last, but a trailing comment can push it up to 64 KiB back,
  // and the comment can hold the same four signature bytes. A candidate is
  // taken only when its directory's layout holds (directoryFits). Failing
  // that, the last candidate is kept, so a damaged archive gets the same
  // answer as before.
  let eocd = -1;
  for (let i = buf.length - 22, floor = Math.max(0, buf.length - 22 - 0xffff); i >= floor; i--) {
    if (buf.readUInt32LE(i) !== EOCD_SIG || i + 22 + buf.readUInt16LE(i + 20) > buf.length) continue;
    if (eocd === -1) eocd = i;
    if (directoryFits(buf, i)) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) return { ok: false, reason: "not-zip" };

  const total = buf.readUInt16LE(eocd + 10);
  const dirSize = buf.readUInt32LE(eocd + 12);
  const dirStart = buf.readUInt32LE(eocd + 16);
  // Multi-disk and ZIP64 archives are not documents a word processor writes.
  if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 6) !== 0 || buf.readUInt16LE(eocd + 8) !== total) return { ok: false, reason: "unsupported" };
  if (total === 0xffff || dirStart === 0xffffffff || dirSize === 0xffffffff) return { ok: false, reason: "unsupported" };
  if (total > MAX_ZIP_ENTRIES) return { ok: false, reason: "unsupported" };
  const dirEnd = dirStart + dirSize;
  if (dirEnd > eocd) return { ok: false, reason: "corrupt" };

  /** @type {{ flags: number, method: number, crc: number, compSize: number, size: number, localOff: number } | null} */
  let found = null;
  let p = dirStart;
  for (let i = 0; i < total; i++) {
    if (p + 46 > dirEnd || buf.readUInt32LE(p) !== CEN_SIG) return { ok: false, reason: "corrupt" };
    const nameLen = buf.readUInt16LE(p + 28);
    const next = p + 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    if (next > dirEnd) return { ok: false, reason: "corrupt" };
    if (buf.toString("utf8", p + 46, p + 46 + nameLen) === wanted) {
      if (found) return { ok: false, reason: "corrupt" };
      found = {
        flags: buf.readUInt16LE(p + 8),
        method: buf.readUInt16LE(p + 10),
        crc: buf.readUInt32LE(p + 16),
        compSize: buf.readUInt32LE(p + 20),
        size: buf.readUInt32LE(p + 24),
        localOff: buf.readUInt32LE(p + 42),
      };
    }
    p = next;
  }
  // The records must fill the directory exactly: one hidden past the declared
  // count (a second word/document.xml, say) would escape the duplicate check.
  if (p !== dirEnd) return { ok: false, reason: "corrupt" };
  if (!found) return { ok: false, reason: "missing" };

  const { flags, method, crc, compSize, size, localOff } = found;
  if (flags & 0x1) return { ok: false, reason: "encrypted" };
  if (compSize === 0xffffffff || size === 0xffffffff || localOff === 0xffffffff) return { ok: false, reason: "unsupported" };
  if (method !== 0 && method !== 8) return { ok: false, reason: "unsupported" };
  if (size > maxBytes) return { ok: false, reason: "too-large" };

  if (localOff + 30 > dirStart || buf.readUInt32LE(localOff) !== LOC_SIG) return { ok: false, reason: "corrupt" };
  const localNameLen = buf.readUInt16LE(localOff + 26);
  const start = localOff + 30 + localNameLen + buf.readUInt16LE(localOff + 28);
  const end = start + compSize;
  if (end > dirStart) return { ok: false, reason: "corrupt" };
  if (buf.readUInt16LE(localOff + 8) !== method || buf.toString("utf8", localOff + 30, localOff + 30 + localNameLen) !== wanted) return { ok: false, reason: "corrupt" };

  const raw = buf.subarray(start, end);
  let data;
  if (method === 0) {
    if (compSize !== size) return { ok: false, reason: "corrupt" };
    data = Buffer.from(raw);
  } else {
    try {
      // One byte of headroom: an entry that inflates past its declared size
      // stops here, at most maxBytes + 1 bytes in, and fails the length check.
      data = inflateRawSync(raw, { maxOutputLength: size + 1 });
    } catch {
      return { ok: false, reason: "corrupt" };
    }
  }
  if (data.length !== size || crc32(data) >>> 0 !== crc) return { ok: false, reason: "corrupt" };
  return { ok: true, data };
}

/* ── WordprocessingML ─────────────────────────────────────────────────────── */

/** XML 1.0's Char production: what a character reference may name. */
function isXmlChar(n) {
  return n === 0x9 || n === 0xa || n === 0xd || (n >= 0x20 && n <= 0xd7ff) || (n >= 0xe000 && n <= 0xfffd) || (n >= 0x10000 && n <= 0x10ffff);
}

const NAMED = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };

/**
 * The five predefined entities and numeric character references, in one pass,
 * so a decoded "&" can never start a second entity ("&amp;lt;" stays "&lt;").
 * A reference to anything XML does not allow as a character (above U+10FFFF, a
 * surrogate, NUL, most C0 controls) is dropped instead of thrown on.
 */
function decodeXmlEntities(s) {
  return s.replace(/&(?:(lt|gt|quot|apos|amp)|#[xX]([0-9a-fA-F]+)|#([0-9]+));/g, (_, name, hex, dec) => {
    if (name) return NAMED[name];
    const n = hex !== undefined ? parseInt(hex, 16) : Number(dec);
    return Number.isSafeInteger(n) && isXmlChar(n) ? String.fromCodePoint(n) : "";
  });
}

/**
 * An XML comment or CDATA section (skipped as a whole), the start of a run
 * (`<w:t>`, whose text readRun reads), the inline tab and breaks (`<w:cr/>` is
 * a line break like `<w:br/>`), the three closing tags that carry structure,
 * and the two containers whose contents are not text: `<w:tabs>` (tab stop
 * settings, each one a `<w:tab>`) and `<mc:Fallback>` (a second copy of a text
 * box for older readers). XML allows whitespace before a tag's ">". Each
 * alternative stops at the next "<" or ">", so a document full of unclosed
 * tags is still read in linear time.
 */
const DOCX_TOKEN = /(<!--|<!\[CDATA\[)|(<w:t)(?:[ \t\r\n]([^<>]*))?>|<w:(tab|br|cr)\b[^<>]*>|<\/w:(p|tc|tr)[ \t\r\n]*>|<(\/?)(w:tabs|mc:Fallback)\b([^<>]*)>/g;

const RUN_END = /<\/w:t[ \t\r\n]*>/y;

/**
 * The text of a run, read from just past its start tag: character data with
 * its references resolved, a CDATA section as it stands, a comment skipped.
 * Returns the text and where reading goes on; text is null when other markup
 * comes before the end tag, and that markup is read next. end means an
 * unterminated comment or CDATA section, or no markup at all, runs to the end
 * of the document. Each character is looked at once.
 *
 * @param {string} source
 * @param {number} from
 * @returns {{ end: true } | { end?: false, text: string | null, next: number }}
 */
function readRun(source, from) {
  let text = "";
  for (let at = from; ; ) {
    const lt = source.indexOf("<", at);
    if (lt === -1) return { end: true };
    text += decodeXmlEntities(source.slice(at, lt));
    if (source.startsWith("<![CDATA[", lt)) {
      const end = source.indexOf("]]>", lt + 9);
      if (end === -1) return { end: true };
      text += source.slice(lt + 9, end);
      at = end + 3;
    } else if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      if (end === -1) return { end: true };
      at = end + 3;
    } else {
      RUN_END.lastIndex = lt;
      return RUN_END.test(source) ? { text, next: RUN_END.lastIndex } : { text: null, next: lt };
    }
  }
}

/** What each structural token contributes to the plain text. */
const DOCX_SEPARATOR = { tab: "\t", br: "\n", cr: "\n", p: "\n", tc: "\t", tr: "\n" };

/**
 * WordprocessingML -> plain text.
 *
 * Reads the text OUT of `<w:t>` runs rather than stripping tags off the whole
 * document: only what the format says is text becomes text, so markup that a
 * single tag-stripping pass would leave behind cannot ride along into the
 * saved file and the evaluation. Deleted revisions (`<w:delText>`) and field
 * codes (`<w:instrText>`) are not runs and are not read.
 *
 * A CDATA section in a run is text as it stands; references are resolved
 * only in ordinary character data.
 *
 * Structure is kept because it separates one requirement from the next:
 * paragraph and row ends become newlines, tabs and cell ends become tabs.
 *
 * One pass, building the text as it goes. Past `maxChars` it stops and
 * returns null, so a document of millions of tiny runs is never held as
 * anything larger than the text it would be refused for.
 *
 * @param {string} xml
 * @param {{ maxChars?: number }} [options]
 * @returns {string | null} null when the text runs past maxChars.
 */
export function docxXmlToText(xml, { maxChars = Infinity } = {}) {
  let out = "";
  let tabStops = 0; // inside <w:tabs>: a <w:tab> there is a setting, not a tab
  let fallback = 0; // inside <mc:Fallback>: a copy of text read from mc:Choice
  let paragraphEnd = false;
  const source = String(xml ?? "");
  const token = new RegExp(DOCX_TOKEN.source, "g");
  for (let m = token.exec(source); m; m = token.exec(source)) {
    const [, skip, run, runAttrs, inline, close, slash, container, attrs] = m;
    // A comment, or a CDATA section outside a run, is not text. Jump past it,
    // so no character is scanned twice; an unterminated one ends the text.
    if (skip) {
      const end = source.indexOf(skip === "<!--" ? "-->" : "]]>", token.lastIndex);
      if (end === -1) break;
      token.lastIndex = end + 3;
      continue;
    }
    let text;
    if (run) {
      if (runAttrs?.endsWith("/")) continue; // <w:t/>: an empty run
      const read = readRun(source, token.lastIndex);
      if (read.end) break;
      token.lastIndex = read.next;
      // Markup inside the run: none of it is read as text, and the tokens
      // from that markup on are read as usual.
      if (read.text === null) continue;
      text = read.text;
    }
    if (container) {
      if (attrs.endsWith("/")) continue;
      const step = slash ? -1 : 1;
      if (container === "w:tabs") tabStops = Math.max(0, tabStops + step);
      else fallback = Math.max(0, fallback + step);
      continue;
    }
    if (fallback) continue;
    if (inline === "tab" && tabStops) continue;
    // Every table cell wraps its text in a <w:p> of its own. Inside a table the
    // cell and row ends are the separators, so the paragraph is not a line too.
    if (paragraphEnd && close !== "tc" && close !== "tr") out += "\n";
    paragraphEnd = close === "p";
    if (paragraphEnd) continue;
    out += text ?? DOCX_SEPARATOR[inline ?? close];
    if (out.length > maxChars) return null;
  }
  if (paragraphEnd) out += "\n";
  return tidy(out);
}

/** The WordprocessingML namespace, transitional and strict. */
const WORD_NS = new Set(["http://schemas.openxmlformats.org/wordprocessingml/2006/main", "http://purl.oclc.org/ooxml/wordprocessingml/main"]);

/**
 * What the namespace check reads: a comment or CDATA section (skipped whole),
 * or the name that opens a start tag, whose attributes NS_ATTRIBUTE then reads
 * one at a time, so a declaration quoted in the text of the posting is not
 * taken for one. A name is any run up to a delimiter, since XML names need not
 * be ASCII. Whitespace is XML's own (space, tab, CR, LF), not JavaScript's
 * `\s`, which also matches characters XML allows in names, such as U+FEFF. An
 * attribute value never holds "<", so no step reads past the next "<" and the
 * scan is linear; attributes are read in a loop, not by one repeated group,
 * which a tag of a million attributes would overflow.
 */
const NS_MARKUP = /<!--|<!\[CDATA\[|<[^ \t\r\n<>!?\/"'=][^ \t\r\n<>\/"'=]*/g;
const NS_ATTRIBUTE = /[ \t\r\n]+([^ \t\r\n<>\/"'=]+)[ \t\r\n]*=[ \t\r\n]*(?:"([^"<]*)"|'([^'<]*)')/y;

/**
 * Whether the document binds the WordprocessingML namespace to a prefix other
 * than `w`, or as the default namespace. Only the declarations are checked;
 * prefixes are not resolved. A value is compared once its references are
 * resolved, as XML compares namespace names. Comments and CDATA sections are
 * skipped the way docxXmlToText skips them, so a declaration there declares
 * nothing, and only attributes of start tags are declarations.
 *
 * @param {string} xml
 */
function otherWordPrefix(xml) {
  const markup = new RegExp(NS_MARKUP.source, "g");
  const attribute = new RegExp(NS_ATTRIBUTE.source, "y");
  for (let m = markup.exec(xml); m; m = markup.exec(xml)) {
    if (m[0] === "<!--" || m[0] === "<![CDATA[") {
      const end = xml.indexOf(m[0] === "<!--" ? "-->" : "]]>", markup.lastIndex);
      if (end === -1) return false;
      markup.lastIndex = end + 3;
      continue;
    }
    // A start tag's attributes, one after another, up to the first thing that
    // is not one. The scan goes on from there.
    attribute.lastIndex = markup.lastIndex;
    for (let a = attribute.exec(xml); a; a = attribute.exec(xml)) {
      markup.lastIndex = attribute.lastIndex;
      const [, name, double, single] = a;
      const prefix = name === "xmlns" ? "" : name.startsWith("xmlns:") ? name.slice(6) : null;
      if (prefix !== null && prefix !== "w" && WORD_NS.has(decodeXmlEntities(double ?? single))) return true;
    }
  }
  return false;
}

const DOCX_REFUSALS = {
  "not-zip": `That .docx could not be opened. Re-save it from Word, or ${PASTE.toLowerCase()}`,
  missing: `That .docx has no document text in it. Re-save it from Word, or ${PASTE.toLowerCase()}`,
  encrypted: "That .docx is password protected. Save an unlocked copy, or paste the posting text.",
  "too-large": TOO_LONG,
  unsupported: `That .docx uses a format this reader doesn't open. Save it again as .docx or PDF, or ${PASTE.toLowerCase()}`,
  corrupt: `That .docx is damaged and could not be read. Re-save it from Word, or ${PASTE.toLowerCase()}`,
};

/**
 * An OOXML part is UTF-8 or UTF-16 (ECMA-376 Part 2). Word writes UTF-8, but
 * other tools may write UTF-16, which read as UTF-8 has no text in it. The
 * encoding is told from the byte order mark, or from how "<?" is encoded when
 * there is none (XML 1.0, Appendix F). The bytes are already within the XML
 * cap, which readZipEntry checks before inflating.
 *
 * @param {Buffer} data
 */
function decodeXml(data) {
  const le = (data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0x3c && data[1] === 0x00 && data[2] === 0x3f && data[3] === 0x00);
  const be = (data[0] === 0xfe && data[1] === 0xff) || (data[0] === 0x00 && data[1] === 0x3c && data[2] === 0x00 && data[3] === 0x3f);
  if (!le && !be) return data.toString("utf8");
  const bom = data[0] === 0xff || data[0] === 0xfe ? 2 : 0;
  // Whole code units only; Buffer has no big-endian decoder, so swap a copy.
  const units = Buffer.from(data.subarray(bom, bom + ((data.length - bom) & ~1)));
  return (be ? units.swap16() : units).toString("utf16le");
}

/**
 * @param {Uint8Array} bytes
 * @returns {Extracted}
 */
export function extractDocx(bytes) {
  const entry = readZipEntry(bytes, "word/document.xml");
  if (!entry.ok) return fail(DOCX_REFUSALS[entry.reason]);
  const xml = decodeXml(entry.data);
  // docxXmlToText reads the w: prefix Word writes. A file that binds the
  // WordprocessingML namespace to any other prefix, or as the default, would
  // lose those elements' text, even with w: text beside it, so it is refused.
  if (otherWordPrefix(xml)) return fail(DOCX_REFUSALS.unsupported);
  // Tidying only shortens text, and not by half for anything but padding.
  const text = docxXmlToText(xml, { maxChars: MAX_JD_CHARS * 2 });
  if (text === null) return fail(TOO_LONG);
  return finish(text, `That .docx has no readable text in it. ${PASTE}`);
}

/* ── PDF ──────────────────────────────────────────────────────────────────── */

const JD_PDF = {
  maxPages: MAX_PDF_PAGES,
  // A bound on the raw text, which carries a separator after every item and a
  // blank line after every page. finish() applies the exact cap once it is
  // tidied, so a posting right at the cap is not refused for its separators.
  maxChars: MAX_JD_CHARS * 2,
  messages: {
    tooManyPages: `That PDF has more than ${MAX_PDF_PAGES} pages. Upload just the job description, or paste its text.`,
    tooMuchText: TOO_LONG,
    noText: `That PDF has no text layer, so it is probably a scan or an image. ${PASTE}`,
    password: "That PDF is password protected. Upload an unlocked copy, or paste the posting text.",
    invalid: `That PDF could not be read. ${PASTE}`,
    unavailable: `PDF reading isn't available in this install (the web app's dependencies are missing; run npm install in web/). ${PASTE}`,
  },
};
const PDF_TIMEOUT = `That PDF took too long to read. ${PASTE}`;
const PDF_MESSAGES = new Set(Object.values(JD_PDF.messages));

/**
 * The PDF read itself, in this process. Only web/scripts/jd-pdf-text.mjs calls
 * it, from the child extractPdf starts, and the tests, through the loader seam.
 *
 * @param {Uint8Array} bytes
 * @param {{ load?: () => Promise<{ getDocument: Function }> }} [options]  Test seam.
 * @returns {Promise<Extracted>}
 */
export async function readPdf(bytes, { load } = {}) {
  try {
    const text = await extractPdfText(bytes, { ...JD_PDF, ...(load ? { load } : {}) });
    return finish(text, JD_PDF.messages.noText);
  } catch (error) {
    // pdf.js has more failure types than the two it names; any other one is
    // still a PDF this upload cannot read.
    const message = error instanceof Error && PDF_MESSAGES.has(error.message) ? error.message : JD_PDF.messages.invalid;
    return fail(message);
  }
}

/** The child's script, in the checkout: assembled at run time, like the root scripts. */
function pdfScript() {
  return path.join(/* turbopackIgnore: true */ resolveCodeRoot(process.cwd(), process.env), "web", "scripts", `jd-pdf-text${".mjs"}`);
}

/**
 * The command and arguments that run Node with core dumps off. Past its heap
 * cap Node aborts, and where core dumps are on the system then writes the
 * reader's memory to disk: hundreds of MB holding the upload's text and the
 * server's environment, API keys included. Node cannot lower that limit
 * itself, so sh does, then becomes Node under the same pid, which is the one
 * the time limit kills. A worker thread's resourceLimits is no substitute:
 * some allocations past it still abort the whole process. Linux leaves the
 * limit to the crash handler where core_pattern names one. Windows has no such
 * limit to lower (#10955).
 *
 * @param {string[]} args
 * @returns {[string, string[]]}
 */
function nodeWithoutCoreDumps(args) {
  if (process.platform === "win32") return [process.execPath, args];
  return ["/bin/sh", ["-c", 'ulimit -c 0; exec "$0" "$@"', process.execPath, ...args]];
}

/**
 * A PDF's text, read in a child Node process that is killed past `timeoutMs`
 * and whose heap is capped at PDF_HEAP_MB. The bytes go in on stdin and one
 * JSON answer comes back on stdout. That answer is checked again here: only a
 * known refusal message is passed on, and text goes through the same tidy and
 * length check as any other file. A crash, a kill or anything unreadable is
 * "could not be read".
 *
 * @param {Uint8Array} bytes
 * @param {{ timeoutMs?: number, script?: string }} [options]  Test seams.
 * @returns {Promise<Extracted>}
 */
export function extractPdf(bytes, { timeoutMs = PDF_TIMEOUT_MS, script = pdfScript() } = {}) {
  if (!existsSync(/* turbopackIgnore: true */ script)) return Promise.resolve(fail(JD_PDF.messages.unavailable));
  // The server's own NODE_OPTIONS (an inspector, a larger heap) is not the reader's.
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const [command, args] = nodeWithoutCoreDumps([`--max-old-space-size=${PDF_HEAP_MB}`, script]);
  return new Promise((resolve) => {
    const child = execFile(
      /* turbopackIgnore: true */ command,
      args,
      { env, timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: MAX_JD_CHARS * 6 + 4096, windowsHide: true, encoding: "utf8" },
      (error, stdout) => {
        if (error) {
          if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return resolve(fail(TOO_LONG));
          if (error.killed) return resolve(fail(PDF_TIMEOUT));
          return resolve(fail(JD_PDF.messages.invalid));
        }
        resolve(readPdfAnswer(stdout));
      },
    );
    // A child that exits before reading all of stdin closes the pipe: the
    // callback above reports that, so the write error is not news.
    child.stdin?.on("error", () => {});
    child.stdin?.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  });
}

/**
 * The child's one line of JSON, trusted no further than this file's own words.
 * @param {string} stdout
 * @returns {Extracted}
 */
function readPdfAnswer(stdout) {
  let answer;
  try {
    answer = JSON.parse(stdout);
  } catch {
    return fail(JD_PDF.messages.invalid);
  }
  if (answer?.ok === true && typeof answer.text === "string") return finish(answer.text, JD_PDF.messages.noText);
  if (answer?.ok === false && PDF_MESSAGES.has(answer.error)) return fail(answer.error);
  return fail(JD_PDF.messages.invalid);
}

/* ── Markdown and plain text ──────────────────────────────────────────────── */

// C0 controls other than tab, newline, form feed and carriage return, and DEL.
// A few are stripped (stray bytes from an editor); more than that is binary.
const CONTROL = /[\u0001-\u0008\u000b\u000e-\u001f\u007f]/g;

/** The most a Markdown or text file may hold: four bytes for each character. */
export const MAX_TEXT_FILE_BYTES = MAX_JD_CHARS * 4;
const TEXT_FILE_TOO_LARGE = `That text file is larger than ${MAX_TEXT_FILE_BYTES / 1000} KB, more than this reader takes for one job description. ${PASTE}`;

/**
 * @param {Uint8Array} bytes
 * @returns {Extracted}
 */
export function extractText(bytes) {
  // Each character is at most four UTF-8 bytes, so a file this large holds
  // more characters than the cap even before tidying. It is refused before it
  // is decoded, with a message that names this limit: tidying might have
  // shortened it, so "too long to store" would not be known to be true.
  if (bytes.length > MAX_TEXT_FILE_BYTES) return fail(TEXT_FILE_TOO_LARGE);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return fail(`That file isn't UTF-8 text. Save it as UTF-8, or ${PASTE.toLowerCase()}`);
  }
  const binary = `That file looks like binary data, not text. ${PASTE}`;
  if (text.includes("\0")) return fail(binary);
  const stripped = text.replace(CONTROL, "");
  if (text.length - stripped.length > Math.max(8, text.length / 100)) return fail(binary);
  return finish(stripped, `That file is empty. ${PASTE}`);
}

/* ── entry point ──────────────────────────────────────────────────────────── */

/**
 * Line endings, page breaks, stray controls, trailing spaces and runs of blank
 * lines tidied.
 * @param {string} raw
 */
function tidy(raw) {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/\f/g, "\n\n")
    .replace(/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/g, "")
    // Only from the start of a run: tried at every space of a long run that
    // ends in text, the plain pattern rescans the rest of it each time.
    .replace(/(?<![ \t])[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Tidied, then refused when empty or too long to store.
 * @param {string} raw
 * @param {string} emptyMessage
 * @returns {Extracted}
 */
function finish(raw, emptyMessage) {
  const text = tidy(raw);
  if (!text) return fail(emptyMessage);
  if (text.length > MAX_JD_CHARS) return fail(TOO_LONG);
  return { ok: true, text };
}

/**
 * Plain text out of an uploaded file, dispatched on its extension after
 * jd-upload.mjs's checks (type, empty, size). Never throws: any fault in a
 * reader fed these bytes becomes a refusal that says how to go on.
 *
 * @param {Uint8Array} bytes
 * @param {string} filename
 * @param {{ pdf?: { timeoutMs?: number, script?: string } }} [options]  Test seam.
 * @returns {Promise<Extracted>}
 */
export async function extractJdFile(bytes, filename, { pdf } = {}) {
  try {
    if (!(bytes instanceof Uint8Array)) return fail(`That file could not be read. ${PASTE}`);
    const refused = jdUploadError({ name: filename, size: bytes.length });
    if (refused) return fail(refused);
    const format = jdUploadFormat(filename);
    if (format === "pdf") return await extractPdf(bytes, pdf);
    if (format === "docx") return extractDocx(bytes);
    return extractText(bytes);
  } catch {
    return fail(`That file could not be read. ${PASTE}`);
  }
}
