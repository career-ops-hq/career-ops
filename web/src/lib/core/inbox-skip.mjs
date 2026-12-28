/**
 * inbox-skip.mjs — the Inbox Skip/undo write to data/pipeline.md (#5269).
 *
 * Skip flips `- [ ]` to `- [x]` on the Pending rows whose posting URL is one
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

/** The longest target inboxRowTarget accepts, in characters: a posting URL as
 *  the writer reads it back, or a `local:jds/` reference. */
export const MAX_URL_LEN = 2048;
const CHECKBOX_LINE = /^(\s*-\s*)\[([ xX])\](.*)$/;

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

/**
 * The URL a stored pipeline cell was written from.
 *
 * pipeline.md escapes `\`, `[` and `]` in a row's URL cell with a backslash
 * (scan.mjs sanitizePipelineUrl), the inverse of scan.mjs
 * unescapeMarkdownField. The escape makes the cell longer than the URL the row
 * was written from, and the length cap is about that URL: unescape before the
 * cap and the match, so a row a scan wrote for a bracketed URL is still
 * matched. (A Skip writes no row whose cell passes the cap: the Skip child
 * refuses it before any write — scan.mjs pipelineUrlCellLength. The
 * percent-encodings for a backtick, less-than, greater-than and pipe cannot
 * be undone and stay as they are.) (Repeated here rather than imported: this
 * file is a byte copy in web/ and cannot load scan.mjs.)
 *
 * @param {unknown} cell the row's first cell as stored
 * @returns {string}
 */
function cellUrl(cell) {
  return String(cell ?? "").replace(/\\([\\[\]])/g, "$1");
}

/**
 * Job URL on a pipeline checkbox line: the first `|` cell, same rule as the
 * web inbox's reader. The whole cell must be an http(s) posting URL, once its
 * markdown escapes are undone; a substring elsewhere on the line is not a
 * match.
 *
 * @param {string} rest text after `- [ ]` / `- [x]`
 * @returns {string | null}
 */
export function jobUrlFromRest(rest) {
  return postingUrl(cellUrl(rest.split("|")[0]));
}

// Any level-two heading ends a section, `##` then a space or a tab, as
// sync-batch-input.mjs reads it.
const SECTION_HEADING = /^##\s/;

/**
 * Which lines a skip or undo may change: the first Pending section, up to
 * the next `##` heading. A file with no Pending heading is a plain checklist,
 * so every line is a candidate except those under a Processed heading.
 *
 * Rows above the Pending heading stay candidates too (unless a Processed
 * heading above already put them out of scope): a plain checklist file keeps
 * its Pending rows there, and appendToPipeline adds `## Pending` to such a
 * file without moving them, so a Skip that appends a row must not take the
 * rows the file already had out of the Inbox's hands.
 *
 * @param {string[]} lines
 * @returns {boolean[]}
 */
function candidateLines(lines) {
  const heads = lines.map((line) => line.trim());
  const pending = heads.findIndex((t) => sectionKind(t) === "pending");
  const ok = new Array(lines.length).fill(false);
  if (pending !== -1) {
    for (let i = pending + 1; i < lines.length && !SECTION_HEADING.test(heads[i]); i++) ok[i] = true;
    let underProcessed = false;
    for (let i = 0; i < pending; i++) {
      if (SECTION_HEADING.test(heads[i])) underProcessed = sectionKind(heads[i]) === "processed";
      else ok[i] = !underProcessed;
    }
    return ok;
  }
  let underProcessed = false;
  for (let i = 0; i < lines.length; i++) {
    if (SECTION_HEADING.test(heads[i])) underProcessed = sectionKind(heads[i]) === "processed";
    else ok[i] = !underProcessed;
  }
  return ok;
}

/**
 * Which line indexes of a pipeline.md text a Skip or undo may change: the
 * candidateLines() scope above, addressed by line index (text.split("\n")).
 * A caller that selects rows itself — Explore's Skip picks the rows it closes
 * and hands them back for the undo — uses this, so its selection is the
 * writer's own row scope instead of a second reading of the file.
 *
 * @param {string} text pipeline.md contents
 * @returns {boolean[]} one flag per line of text.split("\n")
 */
export function skipScope(text) {
  return candidateLines(String(text ?? "").split("\n"));
}

/** What names a checkbox row: the line with the checkbox state left out. */
function rowIdentity(line) {
  const m = String(line).match(CHECKBOX_LINE);
  return m ? `${m[1]}[]${m[3]}` : String(line);
}

/**
 * Flip `- [ ]` ↔ `- [x]` on Pending rows whose job URL equals `url`. scan.mjs
 * stores `[`, `]` and `\` in a URL with a backslash in front; both the posting's
 * own URL and the cell as stored match.
 *
 * @param {string} text pipeline.md contents
 * @param {string} url posting URL or `local:jds/` reference (inboxRowTarget)
 * @param {boolean} done true = Skip (`[x]`), false = undo (`[ ]`)
 * @param {{ row?: string, at?: number, of?: number }} [options] row: the line a
 *   Skip closed — the line as it stands in the file after the flip, checkbox
 *   included. When given, only the row with that text (minus its checkbox
 *   state) may be flipped: the undo of an Explore Skip names the row it
 *   closed, so a second, already-checked row with the same URL keeps its
 *   state. A line number would be the wrong identity — adding or removing a
 *   row above (reconcile) moves another row into the old index. The checkbox
 *   is not part of the identity either: an undo whose write landed but whose
 *   answer was lost retries with the checked text, finds the row now unchecked
 *   and changes nothing (matched, changed 0). `at`: which of identical rows
 *   (same identity, so same text, before and after the flip) this one is — the
 *   n-th (0-based) in the file. Two copies of one URL row are only one row
 *   when `at` names it. `of`: how many lines carried that identity when the
 *   Skip wrote the handle (what applyInboxSkip reports with every row it
 *   changed). An identical line inserted or removed anywhere in the file moves
 *   every later ordinal, so a handle whose count no longer equals `of` cannot
 *   be matched by `at`: it is refused with `stale` instead of reopening the
 *   wrong row or answering ok with nothing changed. The count is the same
 *   before and after the undo's own flip — the checkbox is no part of
 *   identity — so a retried undo still matches.
 * @returns {{ ok: true, text: string, matched: number, changed: number,
 *   rows: { row: string, at: number, of: number }[] } | { ok: false, error: string }}
 *   rows: the lines the change wrote — as they stand in text now, with `at`
 *   the ordinal and `of` the identical-row count to hand back as the handle.
 */
export function applyInboxSkip(text, url, done, options = {}) {
  const parsed = inboxRowTarget(url);
  if (!parsed) return { ok: false, error: "invalid-url" };
  const onlyRow = typeof options?.row === "string" && options.row !== "" ? options.row : null;
  const onlyIdentity = onlyRow === null ? null : rowIdentity(onlyRow);
  const onlyAt = Number.isInteger(options?.at) && options.at >= 0 ? options.at : null;
  const onlyOf = Number.isInteger(options?.of) && options.of >= 1 ? options.of : null;

  // Split on the line terminators themselves, keeping each one, so the file is
  // rebuilt byte for byte: choosing ONE terminator for the whole file (the
  // previous reading) rewrote every LF line of a CRLF file, and vice versa, on a
  // change that is meant to touch one checkbox character (#8959).
  const parts = text.split(/(\r?\n)/);
  const lineOffsets = [];
  for (let i = 0; i < parts.length; i += 2) lineOffsets.push(i);
  const lines = lineOffsets.map((at) => parts[at]);

  const candidate = candidateLines(lines);
  // `at` counts identical rows in the file as it stands — the checkbox is not
  // part of the identity, so flipping one row never moves another's ordinal.
  // Counted for every line first: `of`, how many identical rows there are, is
  // only known after the whole file, and a handle whose count has changed is
  // refused before any line is flipped.
  const identityCounts = new Map();
  const identityAt = [];
  for (let i = 0; i < lines.length; i++) {
    const identity = rowIdentity(lines[i]);
    const at = identityCounts.get(identity) ?? 0;
    identityAt.push(at);
    identityCounts.set(identity, at + 1);
  }
  if (onlyIdentity !== null && onlyOf !== null && (identityCounts.get(onlyIdentity) ?? 0) !== onlyOf) {
    return { ok: false, error: "stale" };
  }

  // Rows go by the posting's own address, without the escapes scan.mjs stores.
  // Only when none has it is `url` read as the stored text (planPendingExpiry,
  // or a URL copied out of pipeline.md).
  const rowTarget = (line) => {
    const m = line.match(CHECKBOX_LINE);
    return m && inboxRowTarget(unescapeMarkdownField(m[3].split("|")[0]));
  };
  const target = lines.some((line, i) => candidate[i] && rowTarget(line) === parsed)
    ? parsed
    : inboxRowTarget(unescapeMarkdownField(parsed)) ?? parsed;
  const want = done ? "x" : " ";
  let matched = 0;
  let changed = 0;
  const rows = [];

  for (let i = 0; i < lines.length; i++) {
    const identity = rowIdentity(lines[i]);
    const at = identityAt[i];
    if (onlyIdentity !== null && identity !== onlyIdentity) continue;
    if (onlyAt !== null && at !== onlyAt) continue;
    if (!candidate[i]) continue;
    const m = lines[i].match(CHECKBOX_LINE);
    if (!m) continue;
    const rest = m[3];
    if (rowTarget(lines[i]) !== target) continue;
    matched += 1;
    const currentlyDone = m[2].toLowerCase() === "x";
    if (currentlyDone === done) continue;
    const line = `${m[1]}[${want}]${rest}`;
    parts[lineOffsets[i]] = line;
    rows.push({ row: line, at, of: identityCounts.get(identity) });
    changed += 1;
  }

  if (matched === 0) return { ok: false, error: "unmatched" };
  return {
    ok: true,
    text: parts.join(""),
    matched,
    changed,
    rows,
  };
}

/**
 * Take rows back out of a pipeline.md text, byte for byte otherwise.
 *
 * A Skip that appended a row for a posting with no row, then failed to close
 * it, removes that row again: Skip lands whole or writes nothing. Only the
 * lines named (as formatPipelineOffer wrote them) are dropped, each one once,
 * and each with its own line terminator, so rows an earlier target closed keep
 * their state and every other line its ending.
 *
 * @param {string} text pipeline.md contents
 * @param {string[]} rows the lines to remove
 * @returns {{ text: string, removed: number }}
 */
export function removeRows(text, rows) {
  const wanted = Array.isArray(rows) ? rows.map((row) => String(row)) : [];
  if (wanted.length === 0) return { text: String(text ?? ""), removed: 0 };
  const parts = String(text ?? "").split(/(\r?\n)/);
  const keep = [];
  let removed = 0;
  for (let i = 0; i < parts.length; i += 2) {
    const at = wanted.indexOf(parts[i]);
    if (at !== -1) {
      wanted.splice(at, 1);
      removed += 1;
      continue;
    }
    keep.push(parts[i], parts[i + 1] ?? "");
  }
  return { text: keep.join(""), removed };
}

function isIgnorableDirectoryFsyncError(err) {
  return ["EINVAL", "ENOTSUP", "ENOSYS"].includes(err?.code)
    || (process.platform === "win32" && ["EACCES", "EPERM"].includes(err?.code));
}

// Replace the file the way scan.mjs atomicWriteFile writes pipeline.md: a
// symlink is followed, so the link stays a link and its target is what
// changes; the temp file sits beside that target, keeps its mode, and is
// fsynced before the rename, then the directory is fsynced.
//
// A throw after the rename has landed (the directory sync failed) is marked
// `committed`: the new content IS the file, so the caller must hand back the
// rows that changed instead of treating the write as lost — a retry would find
// them already closed and answer changed 0 with no undo handle.
function atomicWrite(file, content) {
  const fileStat = lstatSync(file, { throwIfNoEntry: false });
  const target = fileStat?.isSymbolicLink() ? realpathSync(file) : file;
  const tmp = `${target}.tmp-${process.pid}-${randomUUID()}`;
  let fd = null;
  let dirFd = null;
  let renamed = false;
  try {
    const mode = existsSync(target) ? statSync(target).mode & 0o7777 : null;
    fd = openSync(tmp, "wx", 0o600);
    if (mode !== null) fchmodSync(fd, mode);
    writeFileSync(fd, content, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tmp, target);
    renamed = true;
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
    if (renamed && err && typeof err === "object") err.committed = true;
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
 * @param {{ row?: string, at?: number, of?: number }} [rowOptions] passed to
 *   applyInboxSkip: flip only the row a Skip closed (its line, ordinal and
 *   identical-row count)
 * @returns {Promise<{ ok: true, text: string, matched: number, changed: number,
 *   rows: { row: string, at: number, of: number }[], durabilityError?: string }
 *   | { ok: false, error: "invalid-url" | "unmatched" | "not-found" | "busy" | "stale" }>}
 *   durabilityError: the rows changed in the file (its rename landed) but the
 *   directory could not be synced, so the write may not survive a crash —
 *   the rows and their undo handles are still returned with it.
 */
export async function setInboxSkip(pipelinePath, url, done, withLock, lockOptions = {}, rowOptions = {}) {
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
    const result = applyInboxSkip(md, parsed, done, rowOptions);
    if (!result.ok) return result;
    if (result.changed > 0) {
      try {
        atomicWrite(pipelinePath, result.text);
      } catch (err) {
        // The rename landed before the failure: the rows are closed on disk.
        if (err && err.committed === true) {
          return { ...result, durabilityError: String(err.message || err) };
        }
        throw err;
      }
    }
    return result;
  };

  try {
    return await withLock(pipelinePath, run, lockOptions);
  } catch (err) {
    if (err && err.name === "LockTimeoutError") return { ok: false, error: "busy" };
    throw err;
  }
}
