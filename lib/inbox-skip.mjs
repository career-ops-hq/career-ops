/**
 * inbox-skip.mjs — the Inbox Skip/undo write to data/pipeline.md (#5269).
 *
 * Skip flips `- [ ]` to `- [x]` (or a blocked `- [!]` to `- [X]`, keeping the marker to restore) on
 * the Pending rows whose posting URL is one
 * URL (or whose `local:jds/` reference is one reference), and undo flips it back. Only the checkbox character changes: company,
 * role and every other line stay byte-identical. The URL is a matcher, never a
 * filesystem path.
 *
 * This is the one writer of that change. The root inbox-skip.mjs runs it for
 * the dashboard's Inbox `x` and `u` keys, and the web inbox's Skip runs it
 * too. Turbopack cannot import this file from web/, so
 * web/src/lib/core/inbox-skip.mjs is a byte copy. Edit this file, then copy
 * it. The lock is passed in: the core's withPipelineLock, which the web loads
 * from the checkout at request time, so both callers write under one lock.
 */
import {
  closeSync, existsSync, fchmodSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync,
  renameSync, statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
// ./pipeline-sections.mjs is lib/pipeline-sections.mjs in the core and
// web/src/lib/core/pipeline-sections.mjs in the web copy: two files, kept
// equal by web/tests/lib/pipeline-sections-parity.test.mjs.
import { sectionKind, unescapeMarkdownField } from "./pipeline-sections.mjs";

const MAX_URL_LEN = 2048;
// `!` is the blocked row kept in Pending (`- [!] {url} — JD unavailable; …`).
const CHECKBOX_LINE = /^(\s*-\s*)\[([ xX!])\](.*)$/;

/** A trailing note on one cell: what comes after the spaced em dash is the
 *  note, as the web inbox reader splits it (#9162). */
const TRAILING_NOTE = /^(.*?)\s+—\s+(.+)$/;

/** The spaced ASCII `--` note separator that modes/es and modes/ko pipeline
 *  docs write on blocked and finished rows. */
const ASCII_TRAILING_NOTE = /^(.*?)\s+--\s+(.+)$/;

/** The scan keeps a row whose JD was unreadable, or is on hold, `- [ ]` on
 *  purpose (modes/pipeline.md) with this note; such a row is not blocked. */
const SCAN_HOLD_NOTE = /^(?:unreadable|needs_confirmation):/i;

/** What a row points at: a posting URL, or a `local:jds/…` reference. */
const ROW_TARGET = /^(?:https?:\/\/|local:\S)/i;

/** A labeled trailing state cell (`posted:`, `trust:`, `yrs:`, `note:`,
 *  `rank:`), as the web inbox reader parses it. */
const LABELED_SEGMENT = /^(posted|trust|yrs|note|rank):\s(.*)$/i;

/**
 * The posting URL, trimmed, when it is a plain http(s) URL with a host and no
 * credentials; null otherwise. Same rule as postingUrl in
 * web/src/lib/posting-url.mjs.
 *
 * @param {unknown} raw
 * @returns {string | null}
 */
export function postingUrl(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length > MAX_URL_LEN) return null;
  if (/[\0\r\n]/.test(s)) return null;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!u.hostname) return null;
  if (u.username || u.password) return null;
  return s;
}

/**
 * A `local:jds/{file}` reference (modes/_files.md), trimmed, when it names one
 * plain file directly under jds/; null otherwise. A pasted job description has
 * no URL (#7854), so its inbox row is cited this way and is matched the same
 * way a URL is: whole cell, exact string. Same rule as isJdRef in
 * web/src/lib/jd-source.mjs. The reference is a matcher here, never a path.
 *
 * @param {unknown} raw
 * @returns {string | null}
 */
export function jdReference(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s.startsWith(JD_REF_PREFIX)) return null;
  const name = s.slice(JD_REF_PREFIX.length);
  if (name.length > MAX_JD_NAME_LEN || name.includes("..") || !JD_NAME.test(name)) return null;
  return s;
}

const JD_REF_PREFIX = "local:jds/";
const MAX_JD_NAME_LEN = 240;
// One segment: a letter or digit first (no dot file), then letters, marks,
// digits, `.`, `_` or `-`, ending in .md or .txt. No separator, space or control.
const JD_NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*\.(?:md|txt)$/u;

/**
 * What a Skip or undo may target: a posting URL (postingUrl) or a
 * `local:jds/` reference (jdReference).
 *
 * @param {unknown} raw
 * @returns {string | null}
 */
export function inboxRowTarget(raw) {
  return postingUrl(raw) ?? jdReference(raw);
}

/** Split a cell at the EARLIEST eligible trailing-note separator, so
 *  `url -- Error: login required — paste text` splits at ` -- `, not at the
 *  later em dash. The ASCII `--` form is read only where the reader reads it:
 *  on blocked and finished rows, and on a bare URL cell. */
function splitNote(cell, allowAscii = true) {
  const text = String(cell ?? "").trim();
  const em = text.match(TRAILING_NOTE);
  const ascii = allowAscii ? text.match(ASCII_TRAILING_NOTE) : null;
  if (em && ascii) return ascii[1].length < em[1].length ? ascii : em;
  return em ?? ascii;
}

/** A cell's text without the reader's trailing note. */
function noteFree(cell, allowAscii = true) {
  const text = String(cell ?? "").trim();
  const split = splitNote(text, allowAscii);
  return split ? split[1].trim() : text;
}

/**
 * Whether a checked `[X]` row carries the trailing note the reader shows on a
 * blocked or finished row. Skip records a blocked `[!]` row as `[X]`, but an
 * older `[X]` row with no note is an ordinary checked row
 * (`dashboard/internal/data/pending_test.go`), not proof of a blocked row.
 *
 * @param {string} rest text after the checkbox
 * @returns {boolean}
 */
function hasBlockedNote(rest) {
  const cells = rest.split("|").map((s) => s.trim());
  const last = cells.length - 1;
  const label = cells[last]?.match(LABELED_SEGMENT);
  if (label && (label[1].toLowerCase() === "rank" || label[1].toLowerCase() === "note")) return false;
  const split = splitNote(cells[last]);
  if (!split) return false;
  const note = split[2].trim();
  return Boolean(note) && !SCAN_HOLD_NOTE.test(note);
}

/**
 * Job URL on a pipeline checkbox line: the first `|` cell, same rule as the
 * web inbox's reader (a trailing ` — note` or ` -- note` is not part of the
 * URL). The whole cell must be an http(s) posting URL; a substring elsewhere
 * on the line is not a match.
 *
 * @param {string} rest text after `- [ ]` / `- [x]` / `- [!]`
 * @returns {string | null}
 */
export function jobUrlFromRest(rest) {
  return postingUrl(noteFree(rest.split("|")[0]));
}

// Any level-two heading ends a section, `##` then a space or a tab, as
// sync-batch-input.mjs reads it.
const SECTION_HEADING = /^##\s/;
// The Pending section also ends at a level-one heading, as pipelineSection() in
// pipeline-md.mjs reads it.
const PENDING_END = /^##?\s/;

/**
 * Which lines a skip or undo may change: the first Pending section, up to
 * the next `##` or `#` heading. A file with no Pending heading is a plain checklist,
 * so every line is a candidate except those under a Processed heading.
 * `pendingOnly` turns that fallback off, for a caller whose approval covers
 * Pending entries and nothing else.
 *
 * @param {string[]} lines
 * @param {boolean} [pendingOnly]
 * @returns {boolean[]}
 */
function candidateLines(lines, pendingOnly = false) {
  const heads = lines.map((line) => line.trim());
  const pending = heads.findIndex((t) => sectionKind(t) === "pending");
  const ok = new Array(lines.length).fill(false);
  if (pending !== -1) {
    for (let i = pending + 1; i < lines.length && !PENDING_END.test(heads[i]); i++) ok[i] = true;
    return ok;
  }
  if (pendingOnly) return ok;
  let underProcessed = false;
  for (let i = 0; i < lines.length; i++) {
    if (SECTION_HEADING.test(heads[i])) underProcessed = sectionKind(heads[i]) === "processed";
    else ok[i] = !underProcessed;
  }
  return ok;
}

/**
 * Check or uncheck Pending rows whose job URL equals `url`: Skip writes `[x]`
 * on an open `[ ]` row and `[X]` on a blocked `[!]` row (so Undo can tell what
 * it was), leaving an already-checked row alone; Undo writes `[ ]` back, or
 * `[!]` when the skipped row was a noted `[X]`. A legacy unnoted `[X]` row is
 * an ordinary checked row and undoes to `[ ]`. The URL is the row's first cell
 * without the reader's trailing note (` — note`, or ` -- note` on a bare URL
 * cell or a blocked/finished row).
 * scan.mjs stores `[`, `]` and `\` in a URL with a backslash in front; both
 * the posting's own URL and the cell as stored match.
 *
 * @param {string} text pipeline.md contents
 * @param {string} url posting URL or `local:jds/` reference (inboxRowTarget)
 * @param {boolean} done true = Skip (`[x]`), false = undo (`[ ]` / `[!]`)
 * @param {{ pendingOnly?: boolean, expectOpen?: number }} [options] `expectOpen`: how
 *   many open `[ ]` rows the caller expects to flip. Another count means a row was
 *   added or changed since the caller read the file, so nothing is flipped. A
 *   blocked `[!]` row is not open: it is neither counted nor flipped.
 * @returns {{ ok: true, text: string, matched: number, changed: number } | { ok: false, error: string }}
 */
export function applyInboxSkip(text, url, done, { pendingOnly = false, expectOpen } = {}) {
  const parsed = inboxRowTarget(url);
  if (!parsed) return { ok: false, error: "invalid-url" };

  // Split on the line terminators themselves, keeping each one, so the file is
  // rebuilt byte for byte: choosing ONE terminator for the whole file (the
  // previous reading) rewrote every LF line of a CRLF file, and vice versa, on a
  // change that is meant to touch one checkbox character (#8959).
  const parts = text.split(/(\r?\n)/);
  const lineOffsets = [];
  for (let i = 0; i < parts.length; i += 2) lineOffsets.push(i);
  const lines = lineOffsets.map((at) => parts[at]);

  const candidate = candidateLines(lines, pendingOnly);
  // Rows go by the posting's own address, without the escapes scan.mjs stores.
  // Only when none has it is `url` read as the stored text (planPendingExpiry,
  // or a URL copied out of pipeline.md).
  const rowTarget = (line) => {
    const m = line.match(CHECKBOX_LINE);
    if (!m) return null;
    const cells = m[3].split("|");
    // The reader splits a note off the URL cell only when that cell is the
    // row's last (a bare URL row), and reads the ASCII `--` form there whether
    // the row is open or checked, so Skip and Undo see the same target.
    return inboxRowTarget(noteFree(unescapeMarkdownField(cells[0]), cells.length === 1));
  };
  const target = lines.some((line, i) => candidate[i] && rowTarget(line) === parsed)
    ? parsed
    : inboxRowTarget(unescapeMarkdownField(parsed)) ?? parsed;
  let matched = 0;
  let changed = 0;

  for (let i = 0; i < lines.length; i++) {
    if (!candidate[i]) continue;
    const m = lines[i].match(CHECKBOX_LINE);
    if (!m) continue;
    const rest = m[3];
    if (rowTarget(lines[i]) !== target) continue;
    if (expectOpen !== undefined && m[2] === "!") continue;
    matched += 1;
    const currentlyDone = m[2].toLowerCase() === "x";
    if (currentlyDone === done) continue;
    // Skip records a blocked `[!]` row as `[X]`; an unnoted `[X]` row is a
    // legacy checked row, not a skipped blocked one, so Undo restores `[ ]`.
    const want = done
      ? (m[2] === "!" ? "X" : "x")
      : (m[2] === "X" && hasBlockedNote(rest) ? "!" : " ");
    parts[lineOffsets[i]] = `${m[1]}[${want}]${rest}`;
    changed += 1;
  }

  if (matched === 0) return { ok: false, error: "unmatched" };
  if (expectOpen !== undefined && changed > 0 && changed !== expectOpen) return { ok: false, error: "count-changed" };
  return {
    ok: true,
    text: parts.join(""),
    matched,
    changed,
  };
}

function isIgnorableDirectoryFsyncError(err) {
  return ["EINVAL", "ENOTSUP", "ENOSYS"].includes(err?.code)
    || (process.platform === "win32" && ["EACCES", "EPERM"].includes(err?.code));
}

// Replace the file the way scan.mjs atomicWriteFile writes pipeline.md: a
// symlink is followed, so the link stays a link and its target is what
// changes; the temp file sits beside that target, keeps its mode, and is
// fsynced before the rename, then the directory is fsynced.
function atomicWrite(file, content) {
  const fileStat = lstatSync(file, { throwIfNoEntry: false });
  const target = fileStat?.isSymbolicLink() ? realpathSync(file) : file;
  const tmp = `${target}.tmp-${process.pid}-${randomUUID()}`;
  let fd = null;
  let dirFd = null;
  try {
    const mode = existsSync(target) ? statSync(target).mode & 0o7777 : null;
    fd = openSync(tmp, "wx", 0o600);
    if (mode !== null) fchmodSync(fd, mode);
    writeFileSync(fd, content, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tmp, target);
    try {
      dirFd = openSync(dirname(target), "r");
      fsyncSync(dirFd);
    } catch (err) {
      if (!isIgnorableDirectoryFsyncError(err)) throw err;
    } finally {
      if (dirFd !== null) closeSync(dirFd);
      dirFd = null;
    }
  } catch (err) {
    if (fd !== null) closeSync(fd);
    if (dirFd !== null) closeSync(dirFd);
    try { unlinkSync(tmp); } catch { /* best effort */ }
    throw err;
  }
}

/**
 * Read pipeline.md, flip the matching Pending rows and write it back, all
 * inside `withLock`. The file is written only when a checkbox changed.
 *
 * @param {string} pipelinePath absolute path to pipeline.md
 * @param {string} url posting URL
 * @param {boolean} done true = Skip (`[x]`), false = undo (`[ ]`)
 * @param {(path: string, fn: () => unknown, options: object) => Promise<unknown>} withLock
 *   the core's withPipelineLock (pipeline-lock.mjs)
 * @param {{ timeoutMs?: number, retryMs?: number, maxWaitMs?: number }} [lockOptions]
 * @param {{ pendingOnly?: boolean, expectOpen?: number }} [options] see applyInboxSkip
 * @returns {Promise<{ ok: true, text: string, matched: number, changed: number }
 *   | { ok: false, error: "invalid-url" | "unmatched" | "count-changed" | "not-found" | "busy" }>}
 */
export async function setInboxSkip(pipelinePath, url, done, withLock, lockOptions = {}, options = {}) {
  const parsed = inboxRowTarget(url);
  if (!parsed) return { ok: false, error: "invalid-url" };

  const run = () => {
    let md;
    try {
      md = readFileSync(pipelinePath, "utf8");
    } catch (err) {
      if (err && err.code === "ENOENT") return { ok: false, error: "not-found" };
      throw err;
    }
    const result = applyInboxSkip(md, parsed, done, options);
    if (!result.ok) return result;
    if (result.changed > 0) atomicWrite(pipelinePath, result.text);
    return result;
  };

  try {
    return await withLock(pipelinePath, run, lockOptions);
  } catch (err) {
    if (err && err.name === "LockTimeoutError") return { ok: false, error: "busy" };
    throw err;
  }
}
