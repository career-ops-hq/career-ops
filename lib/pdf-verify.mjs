// lib/pdf-verify.mjs — check a rendered PDF with Poppler before it is published (#1926).
//
// generate-pdf.mjs used to write the PDF and index it in data/pdf-index.tsv as
// soon as Chromium returned a buffer. Nothing read the file back, so an
// image-only render (no fonts, no extractable text) was indexed exactly like a
// readable one. The checks here read the file the way a text extractor does:
//
//   pdfinfo    the file parses, has pages, and is not encrypted
//   pdffonts   every font is embedded and maps its glyphs to Unicode
//   pdftotext  the pages carry selectable text
//
// What this does not establish: who produced the file. pdfinfo's Producer and
// Creator are plain strings any tool can write, so they are reported as
// metadata and never gate anything. The evidence that a published PDF is the
// one Chromium rendered is the publication path itself (writeVerifiedPdf): the
// bytes go from page.pdf() to a temp file, that file is verified, compared
// with the rendered buffer, and renamed into place.
//
// Poppler is optional. Without it the verifier reports `unavailable` and the
// caller decides, per CAREER_OPS_PDF_VERIFY, whether that blocks the render.
//
// Imports node builtins only: doctor.mjs loads this before `npm install`.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { renameSyncWithRetry } from './rename-retry.mjs';

export const POPPLER_TOOLS = Object.freeze(['pdfinfo', 'pdffonts', 'pdftotext']);
export const VERIFY_MODES = Object.freeze(['auto', 'require', 'off']);
export const VERIFY_MODE_ENV = 'CAREER_OPS_PDF_VERIFY';

/**
 * Fewest non-whitespace characters a page set must yield to count as text.
 * A floor that separates a text layer from an image-only or near-empty render,
 * not a measure of content: any real CV or cover letter is far above it.
 */
export const MIN_TEXT_CHARS = 50;

/** The tools run at the same time, so this also bounds one whole check. */
export const TOOL_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 5_000;
const MAX_TOOL_OUTPUT = 16 * 1024 * 1024;
// How far past startxref to look for a cross-reference stream's dictionary.
const XREF_OBJECT_SCAN = 16 * 1024;
const OBJECT_HEADER = /^\d+\s+\d+\s+obj\b/;
const OBJECT_END = /^(?:stream|endobj)\b/;
// A name runs from its `/` to the next PDF whitespace or delimiter.
const NAME_END = /[\0\t\n\f\r ()<>[\]{}/%]/;
const XREF_TYPE = /\/Type[\0\t\n\f\r ]*\/XRef(?![^\0\t\n\f\r ()<>[\]{}/%])/;
// The entries of the outer dictionary of the object at the start of `text`,
// read up to its `stream` or `endobj`. A comment becomes a space, as PDF reads
// it. A string, an inner dictionary or an array becomes `?`, a value that is
// not a name, so none of them can end the dictionary, name its type, or let
// the names on either side of it read as one entry. A comment runs to the end of its line, a
// literal string until its outer parenthesis closes, and a name is read whole,
// so `/stream` is a value, not the keyword. Returns undefined when `text` does
// not start with an object header.
function objectDictionary(text) {
  const header = OBJECT_HEADER.exec(text);
  if (!header) return undefined;
  let out = '';
  let depth = 0;
  let i = header[0].length;
  while (i < text.length) {
    const c = text[i];
    if (c === '%') {
      while (i < text.length && text[i] !== '\r' && text[i] !== '\n') i++;
      out += ' ';
    } else if (c === '(') {
      let parens = 0;
      for (; i < text.length; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === '(') parens++;
        else if (text[i] === ')' && --parens === 0) break;
      }
      i++;
      out += '?';
    } else if (c === '<' || c === '[') {
      if (c === '<' && text[i + 1] !== '<') {
        while (i < text.length && text[i] !== '>') i++;
        i++;
        out += '?';
      } else {
        out += depth ? '?' : ' ';
        depth++;
        i += c === '<' ? 2 : 1;
      }
    } else if ((c === '>' && text[i + 1] === '>') || c === ']') {
      depth = Math.max(0, depth - 1);
      i += c === '>' ? 2 : 1;
      out += ' ';
    } else if (c === '/') {
      let end = i + 1;
      while (end < text.length && !NAME_END.test(text[end])) end++;
      out += depth === 1 ? text.slice(i, end) : ' ';
      i = end;
    } else if ((c === 's' || c === 'e') && !/\w/.test(text[i - 1]) && OBJECT_END.test(text.slice(i, i + 7))) {
      break;
    } else {
      out += depth === 1 ? c : ' ';
      i++;
    }
  }
  return out;
}

const DAMAGE_RE = /^(?:Syntax Error|Internal Error)\b.*$/m;
// NTSTATUS codes a Windows process exits with when the loader could not start
// it, so the tool never ran. Any other NTSTATUS exit, such as the access
// violation 0xC0000005, is a tool that ran and crashed.
const WINDOWS_LOADER_FAILURES = new Set([
  0xC000007B, // STATUS_INVALID_IMAGE_FORMAT: a 32-bit/64-bit DLL mix
  0xC0000135, // STATUS_DLL_NOT_FOUND
  0xC0000138, // STATUS_ORDINAL_NOT_FOUND
  0xC0000139, // STATUS_ENTRYPOINT_NOT_FOUND
  0xC0000142, // STATUS_DLL_INIT_FAILED
]);
const FONT_TAIL_RE = /\s(yes|no)\s+(yes|no)\s+(yes|no)\s+(\d+)\s+(\d+)\s*$/;

export const POPPLER_INSTALL_HINT = 'Install Poppler: brew install poppler (macOS), '
  + 'sudo apt install poppler-utils (Debian/Ubuntu), sudo dnf install poppler-utils (Fedora), '
  + 'winget install oschwartz10612.Poppler or scoop install poppler (Windows; open a new terminal and check that `pdfinfo -v` runs).';

/**
 * Where CAREER_OPS_PDF_VERIFY comes from: the shell first, then the data
 * root's .env, the precedence lib/browser-launch.mjs gives its settings. A
 * variable set in the shell wins even when empty, so an export can override
 * the .env. The .env is parsed, never applied to process.env.
 *
 * @param {{projectRoot?: string, processEnv?: Record<string, string|undefined>}} [opts]
 * @returns {{value: string|undefined, source: 'shell'|'.env'|'default'}}
 */
export function verifyModeSetting({ projectRoot, processEnv = process.env } = {}) {
  if (processEnv[VERIFY_MODE_ENV] !== undefined) return { value: processEnv[VERIFY_MODE_ENV], source: 'shell' };
  if (projectRoot) {
    try {
      const contents = readFileSync(join(projectRoot, '.env'), 'utf8');
      const value = parseEnv(contents.endsWith('\n') ? contents : `${contents}\n`)[VERIFY_MODE_ENV];
      if (value !== undefined) return { value, source: '.env' };
    } catch {
      // No .env, or unreadable: the default applies.
    }
  }
  return { value: undefined, source: 'default' };
}

/**
 * Read the verification mode from an explicit value, else from the shell or
 * the data-root .env (verifyModeSetting).
 *
 * @param {string|undefined|null} [value] - undefined means "read the setting".
 * @param {{projectRoot?: string, processEnv?: Record<string, string|undefined>}} [opts]
 * @returns {'auto'|'require'|'off'}
 * @throws {Error} For any other value, so a typo cannot turn the gate off.
 */
export function resolveVerifyMode(value, opts = {}) {
  const setting = value === undefined ? verifyModeSetting(opts) : { value, source: 'argument' };
  const mode = String(setting.value ?? '').trim().toLowerCase() || 'auto';
  if (!VERIFY_MODES.includes(mode)) {
    const where = setting.source === '.env' ? ' (from .env)' : '';
    throw new Error(`Invalid ${VERIFY_MODE_ENV} "${setting.value}"${where}. Use: ${VERIFY_MODES.join(', ')}`);
  }
  return mode;
}

/** The mode of the two that checks more: `require`, then `auto`, then `off`. */
export function stricterVerifyMode(a, b) {
  const strictness = ['off', 'auto', 'require'];
  return strictness.indexOf(a) > strictness.indexOf(b) ? a : b;
}

/**
 * Whether an exit code says Windows could not load the program at all. Such a
 * tool counts as missing; one that crashed while reading a file does not.
 *
 * @param {number|null} code
 * @param {string} [platform]
 * @returns {boolean}
 */
export function isLoaderFailure(code, platform = process.platform) {
  return platform === 'win32' && WINDOWS_LOADER_FAILURES.has(code);
}

/**
 * `path` with its relative entries read against this process's directory. The
 * tools run in the PDF's directory, where Linux would look a relative entry up
 * instead, so doctor could find Poppler and a render miss it.
 *
 * @param {string|undefined} path - A PATH value.
 * @returns {string|undefined}
 */
export function absoluteSearchPath(path) {
  if (path === undefined) return undefined;
  return path.split(delimiter).map((entry) => {
    // Windows ignores an empty entry and allows quoted ones; POSIX reads an
    // empty entry as the current directory.
    if (process.platform === 'win32' && (entry === '' || entry.includes('"'))) return entry;
    return isAbsolute(entry) ? entry : resolve(entry);
  }).join(delimiter);
}

/**
 * Run one tool and describe how it ended. Never rejects.
 *
 * @param {string} tool
 * @param {string[]} args
 * @param {{cwd?: string, timeout?: number, path?: string}} [opts] - `path` is the
 *   PATH the tool is looked up on; this process's by default.
 * @returns {Promise<{code: number|null, signal: string|null, missing: boolean, timedOut: boolean, stdout: string, stderr: string, error: string}>}
 */
export function runTool(tool, args, { cwd, timeout = TOOL_TIMEOUT_MS, path } = {}) {
  const searchPath = absoluteSearchPath(path ?? process.env.PATH);
  const env = searchPath === undefined ? process.env : { ...process.env, PATH: searchPath };
  return new Promise((resolvePromise) => {
    execFile(tool, args, { cwd, env, timeout, maxBuffer: MAX_TOOL_OUTPUT, encoding: 'utf8', windowsHide: true }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
      resolvePromise({
        code,
        signal: err?.signal ?? null,
        missing: err?.code === 'ENOENT' || isLoaderFailure(code),
        timedOut: Boolean(err?.killed && err?.signal),
        stdout: stdout || '',
        stderr: stderr || '',
        error: err && code === null ? String(err.code || err.message) : '',
      });
    });
  });
}

/**
 * Which Poppler tools answer a version probe. Poppler exits 0 on `-v`; Xpdf's
 * builds of the same tools print their version and exit 99 (see probeRan in
 * intake.mjs).
 *
 * `missing` uses the rule verification uses, so a tool listed there means a
 * render in auto mode is published unverified. A tool that is on PATH but
 * cannot run (EACCES, a crash, no version line) is `unusable` instead: a
 * render does not fall back for it, it fails.
 *
 * @param {{run?: typeof runTool}} [opts]
 * @returns {Promise<{available: boolean, missing: string[], unusable: {tool: string, reason: string}[]}>}
 */
export async function probePoppler({ run = runTool } = {}) {
  const results = await Promise.all(POPPLER_TOOLS.map((tool) => run(tool, ['-v'], { timeout: PROBE_TIMEOUT_MS })));
  const missing = [];
  const unusable = [];
  POPPLER_TOOLS.forEach((tool, i) => {
    const r = results[i];
    if (r.missing) missing.push(tool);
    else if (!(r.code === 0 || r.code === 99)) unusable.push({ tool, reason: runProblem(r) || `exit ${r.code}` });
    else if (!/version/i.test(`${r.stdout}${r.stderr}`)) unusable.push({ tool, reason: 'it printed no version' });
  });
  return { available: missing.length === 0 && unusable.length === 0, missing, unusable };
}

/**
 * Parse `pdfinfo` output into a key/value map.
 *
 * @param {string} stdout
 * @returns {Record<string, string>}
 */
export function parsePdfInfo(stdout) {
  const fields = {};
  for (const line of String(stdout).split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at > 0) fields[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return fields;
}

/**
 * Parse `pdffonts` rows. The emb/sub/uni flags and the object reference are
 * read from the end of each row: the name column is padded to 36 characters
 * and a longer name pushes every later column right, so fixed offsets drift.
 *
 * @param {string} stdout
 * @returns {{fonts: Array<{name: string, embedded: boolean, unicode: boolean, row: string}>, unparsed: string[]} | null}
 *   null when the output has no pdffonts header at all.
 */
export function parsePdfFonts(stdout) {
  const lines = String(stdout).split(/\r?\n/);
  const rule = lines.findIndex((line) => /^-+(?: -+)+\s*$/.test(line));
  if (rule < 1 || !/^name\s/.test(lines[rule - 1])) return null;
  const fonts = [];
  const unparsed = [];
  for (const row of lines.slice(rule + 1)) {
    if (!row.trim()) continue;
    const tail = FONT_TAIL_RE.exec(row);
    if (!tail) {
      unparsed.push(row.trim());
      continue;
    }
    fonts.push({
      name: row.trim().split(/\s+/)[0],
      embedded: tail[1] === 'yes',
      unicode: tail[3] === 'yes',
      row: row.trim(),
    });
  }
  return { fonts, unparsed };
}

/** Non-whitespace characters, counted by code point. */
export function countTextChars(text) {
  return [...String(text).replace(/\s+/gu, '')].length;
}

function firstLine(text) {
  return String(text).split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
}

function runProblem(run) {
  if (run.timedOut) return 'did not finish (stopped after a timeout), so the file was not verified';
  if (run.signal) return `was interrupted (${run.signal}), so the file was not verified`;
  if (run.error) return `could not run (${run.error})`;
  const damage = DAMAGE_RE.exec(run.stderr)?.[0].trim();
  if (run.code !== 0) return `could not read the file (exit ${run.code}${damage || firstLine(run.stderr) ? `: ${damage || firstLine(run.stderr)}` : ''})`;
  return '';
}

/**
 * Byte-level checks a PDF reader would otherwise repair in silence: Poppler
 * rebuilds a missing or misplaced cross-reference table without a word, while
 * a stricter parser on the receiving end may refuse the file. Needs no tools,
 * so it runs whether or not Poppler is installed.
 *
 * @param {Buffer} bytes
 * @returns {string[]} Problems found; empty when the structure is sound.
 */
export function checkPdfStructure(bytes) {
  const errors = [];
  if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    return ['the file does not start with a PDF header (%PDF-)'];
  }
  const tail = bytes.subarray(Math.max(0, bytes.length - 1024)).toString('latin1');
  if (!/%%EOF\s*$/.test(tail)) errors.push('the file does not end with %%EOF, so it is probably truncated');
  const startxref = [...tail.matchAll(/startxref\s+(\d+)/g)].pop();
  if (!startxref) {
    errors.push('the file has no startxref pointer to its cross-reference table');
  } else {
    const offset = Number(startxref[1]);
    const at = bytes.subarray(offset, offset + XREF_OBJECT_SCAN).toString('latin1');
    // A table starts with `xref`; a cross-reference stream (PDF 1.5) is an
    // object whose dictionary says /Type /XRef. Any other object is the wrong place.
    const streamDict = objectDictionary(at);
    if (offset >= bytes.length || !(/^xref\b/.test(at) || (streamDict !== undefined && XREF_TYPE.test(streamDict)))) {
      errors.push(`startxref points to byte ${offset}, where there is no cross-reference table`);
    }
  }
  return errors;
}

/**
 * Decide from the three tools' results. Pure, so every outcome can be tested
 * without Poppler installed.
 *
 * @param {{info: object, fonts: object, text: object}} runs - runTool results.
 * @param {{expectedPages?: number, minTextChars?: number}} [opts]
 * @returns {{status: 'verified'|'failed'|'unavailable', errors: string[], missing: string[], details: object}}
 */
export function evaluatePopplerRuns(runs, { expectedPages, minTextChars = MIN_TEXT_CHARS } = {}) {
  const byTool = { pdfinfo: runs.info, pdffonts: runs.fonts, pdftotext: runs.text };
  const details = { pages: null, encrypted: null, fonts: [], textChars: null, metadata: {} };
  // A missing tool only removes its own checks. What the others found still
  // counts: with pdffonts absent, a pdftotext timeout fails the file exactly
  // as it would with pdffonts installed.
  const missing = POPPLER_TOOLS.filter((tool) => byTool[tool]?.missing);

  const errors = [];
  // One line per distinct problem: a file none of the tools can open would
  // otherwise report the same parse error three times.
  const problems = new Map();
  for (const tool of POPPLER_TOOLS) {
    if (missing.includes(tool)) continue;
    const problem = runProblem(byTool[tool]);
    if (problem) problems.set(problem, [...(problems.get(problem) || []), tool]);
  }
  for (const [problem, tools] of problems) errors.push(`${tools.join(', ')} ${problem}`);
  // A tool that read the file to the end but complained on the way is a
  // warning, not a verdict: Poppler reports many recoverable quirks as syntax
  // errors, and which ones differs between releases. Structural damage is
  // checkPdfStructure's job, and the checks below judge the content.
  const warnings = [...new Set(POPPLER_TOOLS
    .filter((tool) => byTool[tool].code === 0)
    .map((tool) => DAMAGE_RE.exec(byTool[tool].stderr)?.[0].trim())
    .filter(Boolean))];

  if (runs.info.code === 0) {
    const info = parsePdfInfo(runs.info.stdout);
    details.metadata = { producer: info.Producer || '', creator: info.Creator || '' };
    const pages = /^\d+$/.test(info.Pages || '') ? Number(info.Pages) : null;
    details.pages = pages;
    if (!pages) errors.push('pdfinfo found no pages');
    else if (Number.isInteger(expectedPages) && pages !== expectedPages) {
      errors.push(`pdfinfo counts ${pages} page(s) but the render produced ${expectedPages}`);
    }
    details.encrypted = info.Encrypted ?? null;
    if (details.encrypted === null) errors.push('pdfinfo did not report whether the file is encrypted');
    else if (!/^no\b/i.test(details.encrypted)) errors.push(`the file is encrypted, which ATS parsers may refuse (pdfinfo: ${details.encrypted})`);
  }

  if (runs.fonts.code === 0) {
    const parsed = parsePdfFonts(runs.fonts.stdout);
    if (!parsed) {
      errors.push('pdffonts output could not be read');
    } else {
      details.fonts = parsed.fonts.map(({ name, embedded, unicode }) => ({ name, embedded, unicode }));
      if (parsed.unparsed.length) errors.push(`pdffonts rows could not be read: ${parsed.unparsed.join(' | ')}`);
      if (!parsed.fonts.length) errors.push('the file uses no fonts, so it has no text layer');
      const notEmbedded = parsed.fonts.filter((font) => !font.embedded).map((font) => font.name);
      if (notEmbedded.length) errors.push(`fonts not embedded: ${notEmbedded.join(', ')}`);
      const noUnicode = parsed.fonts.filter((font) => !font.unicode).map((font) => font.name);
      if (noUnicode.length) errors.push(`fonts without a Unicode mapping (text may extract as garbage): ${noUnicode.join(', ')}`);
    }
  }

  if (runs.text.code === 0) {
    details.textChars = countTextChars(runs.text.stdout);
    if (details.textChars < minTextChars) {
      errors.push(`pdftotext extracted ${details.textChars} non-whitespace character(s); at least ${minTextChars} expected from selectable text`);
    }
  }

  const status = errors.length ? 'failed' : missing.length ? 'unavailable' : 'verified';
  return { status, errors, warnings, missing, details };
}

/**
 * Verify one PDF file: its byte structure, then Poppler's reading of it.
 *
 * Each tool runs with the file's directory as its working directory and the
 * bare file name as its argument. Windows builds of Poppler have mishandled
 * non-ASCII paths, and a user profile directory often has one; the working
 * directory is set through the Unicode process API, so only the file name has
 * to survive the tool's own argument handling.
 *
 * @param {string} pdfPath
 * @param {{expectedPages?: number, minTextChars?: number, run?: typeof runTool, timeout?: number, popplerPath?: string}} [opts]
 * @returns {Promise<ReturnType<typeof evaluatePopplerRuns>>}
 */
export async function verifyPdfFile(pdfPath, { run = runTool, timeout = TOOL_TIMEOUT_MS, popplerPath, ...rest } = {}) {
  const structure = checkPdfStructure(readFileSync(pdfPath));
  const cwd = dirname(pdfPath);
  const arg = `.${sep}${basename(pdfPath)}`;
  const runOpts = { cwd, timeout, ...(popplerPath === undefined ? {} : { path: popplerPath }) };
  const [info, fonts, text] = await Promise.all([
    run('pdfinfo', ['-enc', 'UTF-8', arg], runOpts),
    run('pdffonts', [arg], runOpts),
    run('pdftotext', ['-enc', 'UTF-8', arg, '-'], runOpts),
  ]);
  const result = evaluatePopplerRuns({ info, fonts, text }, rest);
  if (!structure.length) return result;
  // A broken structure fails the file even without Poppler; `missing` still
  // says what could not be checked.
  return { ...result, status: 'failed', errors: [...structure, ...result.errors] };
}

/**
 * The permissions a new file gets here, read from an empty one. Node can report
 * the umask only by changing it for a moment, for every thread of the process.
 */
function newFileMode(probePath) {
  writeFileSync(probePath, '', { flag: 'wx' });
  try {
    return lstatSync(probePath).mode & 0o777;
  } finally {
    rmSync(probePath, { force: true });
  }
}

/** A rendered PDF failed verification; nothing was published. */
export class PdfVerificationError extends Error {
  constructor(message, result) {
    super(message);
    this.name = 'PdfVerificationError';
    this.code = 'PDF_VERIFICATION_FAILED';
    this.result = result;
  }
}

/**
 * The permissions of the regular file at `path`, or undefined for a new file
 * or a symlink: the rule writeFileAtomic applies (tracker-utils.mjs, #9726),
 * which this module cannot import because it needs packages.
 */
function existingFileMode(path) {
  try {
    const stat = lstatSync(path);
    return stat.isFile() ? stat.mode & 0o777 : undefined;
  } catch {
    return undefined;
  }
}

/** What a rename keeps and another render's file does not share. Undefined when there is no file. */
function fileStamp(path) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return stat && `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`;
}

function writtenAt(path) {
  return lstatSync(path, { bigint: true }).mtimeNs;
}

/**
 * Whether the file at `outputPath` is still the one writeVerifiedPdf() published
 * there. The caller asks this under the manifest lock: another render may have
 * replaced the PDF while this one waited, and the row belongs to that render.
 *
 * @param {string} outputPath
 * @param {string} stamp - The `stamp` writeVerifiedPdf() returned.
 * @returns {boolean} False as well when the file is gone.
 */
export function isPublishedPdf(outputPath, stamp) {
  return fileStamp(outputPath) === stamp;
}

/**
 * Publish a rendered PDF at `outputPath` only if it passes verification.
 *
 * The bytes are written to a sibling temp file, the verifier reads that file,
 * the file is compared with the rendered buffer, and only then is it renamed
 * over `outputPath`. The file that was checked is the file that is published,
 * and a failure, a verifier crash or a killed process never touches the
 * previous PDF. The caller updates the manifest after this returns, so a
 * rejected render never reaches it either.
 *
 * The temp file is readable by its owner only, so nobody else can read a CV
 * that is still being checked and may never be published. It is published with
 * the previous PDF's permissions, or those of any new file when there is none.
 * The previous PDF's are read again at publication: the check takes a while,
 * and the user may restrict the PDF during it.
 *
 * An aborted `signal` means the caller no longer waits for this PDF and may
 * have written its own, so nothing is published. Nor is it when a PDF painted
 * after this one took the path during the check: the check must not let the
 * older of two renders win.
 *
 * Without Poppler: `require` rejects; `auto` publishes and reports
 * `unverified` so the caller can say so; `off` publishes without checking.
 *
 * @param {string} outputPath
 * @param {Buffer} buffer - The bytes Chromium returned.
 * @param {{mode?: 'auto'|'require'|'off', expectedPages?: number, popplerPath?: string, signal?: AbortSignal, verifier?: typeof verifyPdfFile}} [opts]
 * @returns {Promise<{verification: 'verified'|'unverified'|'skipped', result: object|null, stamp: string}>}
 *   `stamp` identifies the published file for isPublishedPdf().
 * @throws {PdfVerificationError} When the PDF fails, or Poppler is missing under `require`.
 * @throws {Error} When a newer PDF took the path during the check.
 */
export async function writeVerifiedPdf(outputPath, buffer, { mode = 'auto', expectedPages, popplerPath, signal, verifier = verifyPdfFile } = {}) {
  // An ASCII name of its own, not the output's: the tools get only this name
  // as an argument (see verifyPdfFile), so a non-ASCII CV name never reaches them.
  const tmpPath = join(dirname(outputPath), `.career-ops-verify-${process.pid}-${randomUUID()}.pdf.tmp`);
  try {
    const fileMode = existingFileMode(outputPath);
    const previous = fileStamp(outputPath);
    // Not fileMode itself: a write-only PDF (0200) would give a temp file that
    // neither the tools nor the comparison below can read.
    writeFileSync(tmpPath, buffer, { flag: 'wx', flush: true, mode: 0o600 });
    // The umask applies to the mode above and may have taken the owner's read
    // bit. Only then, because some mounts (FAT) refuse chmod.
    if (!(lstatSync(tmpPath).mode & 0o400)) chmodSync(tmpPath, 0o600);
    let result = null;
    let verification = 'skipped';
    if (mode !== 'off') {
      result = await verifier(tmpPath, { expectedPages, ...(popplerPath === undefined ? {} : { popplerPath }) });
      if (result?.status === 'unavailable') {
        if (mode === 'require') {
          throw new PdfVerificationError(
            `PDF verification is required (${VERIFY_MODE_ENV}=require) but Poppler is not available: `
              + `${result.missing.join(', ')} not found on PATH. ${POPPLER_INSTALL_HINT}`,
            result,
          );
        }
        verification = 'unverified';
      } else if (result?.status === 'verified') {
        verification = 'verified';
      } else {
        const errors = result?.errors?.length ? result.errors : ['the verifier returned no verdict'];
        throw new PdfVerificationError(`PDF verification failed:\n${errors.map((e) => `  - ${e}`).join('\n')}`, result);
      }
    }
    if (signal) {
      // The caller may have left while this process was busy, with its
      // disconnect still unread. The second turn starts after a full poll, so
      // the signal is up to date.
      await nextTurn();
      await nextTurn();
      signal.throwIfAborted();
    }
    // Nothing from here to the rename waits, so what is read here still holds
    // when the PDF is published.
    if (!readFileSync(tmpPath).equals(Buffer.from(buffer))) {
      throw new PdfVerificationError('PDF verification failed: the file changed on disk while it was being verified', result);
    }
    // Its time alone does not say so: a file already there may carry one from the future.
    const current = fileStamp(outputPath);
    if (current && current !== previous && writtenAt(outputPath) > writtenAt(tmpPath)) {
      throw new Error(`a newer ${basename(outputPath)} was written while this one was being checked, so this one was not published`);
    }
    const publishMode = existingFileMode(outputPath) ?? fileMode ?? newFileMode(`${tmpPath}.mode`);
    if (existingFileMode(tmpPath) !== publishMode) chmodSync(tmpPath, publishMode);
    // Read before the rename: afterwards the path may already hold another render's file.
    const stamp = fileStamp(tmpPath);
    renameSyncWithRetry(tmpPath, outputPath);
    return { verification, result, stamp };
  } finally {
    try {
      rmSync(tmpPath, { force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // A leftover hidden temp file must not replace the error being thrown.
    }
  }
}
