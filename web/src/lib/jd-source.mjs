/**
 * jd-source.mjs — the pasted job description, as a first-class posting.
 *
 * Add job takes a link or a block of pasted JD text. Only the link has a URL,
 * so the paste needs an identity of its own before the existing machinery can
 * carry it. Rather than invent one, this reuses the reference form the core
 * already uses everywhere a JD is cited without a live posting behind it:
 *
 *   local:jds/{filename}
 *
 * That form is read by modes/pipeline.md and modes/triage.md, written by
 * archive-posting.mjs, the apify plugin and capture-jd.mjs's pasted capture, and
 * matched by outcome.mjs in the tracker notes. A row carrying one flows through
 * data/pipeline.md, readInbox and the inbox triage view untouched.
 *
 * Deliberately NOT a URL scheme: `local:` is not fetchable, and the URL checks
 * refuse every non-http scheme on purpose (javascript:, file:). Keeping the JD
 * reference outside them means a pasted `file:///etc/passwd` is still refused
 * for exactly the reason it always was.
 *
 * NO node builtins here, deliberately: the Add job form is a client component,
 * so this module is bundled for the browser. Reading the file a reference names
 * lives in jd-local.mjs, which only the server imports. The archive itself is
 * written by the core (capture-jd.mjs), and the limits and messages below are
 * the core's: web/tests/lib/jd-source.test.mjs fails when the two drift.
 *
 * First written by Eli Robinson in #3770; adapted to the core capture writer
 * for #7854.
 */

export const JD_REF_PREFIX = "local:jds/";

/** Longest JD we will store, in characters (capture-jd.mjs MAX_PASTED_JD_CHARS). */
export const MAX_JD_CHARS = 200_000;

/**
 * Shortest thing we will accept as a job description, in characters after
 * trimming (capture-jd.mjs MIN_PASTED_JD_CHARS).
 *
 * A one-line paste is almost always a mis-paste (a job TITLE, a truncated
 * clipboard, an accidental paste of whatever was copied before). Evaluating it
 * produces a confident-looking A-F report scored against nothing. Refuse
 * instead.
 */
export const MIN_JD_CHARS = 200;

/** Longest file name accepted behind the prefix; filesystems allow 255 bytes. */
const MAX_NAME_CHARS = 240;

/**
 * One path segment: a letter or digit first (no dot file), then letters, marks,
 * digits, `.`, `_` or `-`, ending in `.md` or `.txt`. The letter classes are
 * Unicode, because capture names keep a company written in another script
 * (jd-capture.mjs captureSlug). No separator, no space, no control or format
 * character, so nothing in the name can mean anything to a path or a prompt.
 */
const SAFE_FILENAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*\.(?:md|txt)$/u;

/**
 * Is this string a JD reference this app wrote or can safely resolve?
 *
 * Strict by construction, because the value reaches `path.join(root, "jds", …)`
 * on the server: one path segment, no traversal, no separators, no leading dot,
 * `.md` or `.txt` only. A `local:` string that fails here is refused outright
 * by /api/run; it never reaches the filesystem or the worker.
 *
 * @param {unknown} s
 * @returns {boolean}
 */
export function isJdRef(s) {
  if (typeof s !== "string" || !s.startsWith(JD_REF_PREFIX)) return false;
  const name = s.slice(JD_REF_PREFIX.length);
  return name.length <= MAX_NAME_CHARS && SAFE_FILENAME.test(name) && !name.includes("..");
}

/**
 * The repo-relative path a reference points at, or "" when it is not one.
 * Always forward-slashed: it is used both in prompts and in `path.join(root, …)`,
 * and that form is accepted on every platform.
 *
 * @param {string} ref
 * @returns {string}
 */
export function jdRefPath(ref) {
  return isJdRef(ref) ? `jds/${ref.slice(JD_REF_PREFIX.length)}` : "";
}

/**
 * Validate the text before it is sent, so the form can answer at once. The
 * server checks again (capture-jd.mjs validatePastedText) and its answer is the
 * one that counts; these messages are the same words, kept equal by a test.
 *
 * @param {unknown} text
 * @returns {{ok: true, text: string} | {ok: false, reason: "empty" | "not-text" | "too-short" | "too-long", error: string}}
 */
export function validateJdText(text) {
  const t = typeof text === "string" ? text.replace(/\r\n?/g, "\n").trim() : "";
  if (!t) return { ok: false, reason: "empty", error: "Paste the job description first." };
  if (t.includes("\u0000")) return { ok: false, reason: "not-text", error: "That text contains a NUL character, so it can't be saved as a job description. Copy the posting again and paste it here." };
  if (t.length < MIN_JD_CHARS) {
    return { ok: false, reason: "too-short", error: `That is only ${t.length} characters. Paste the whole posting, not just the title.` };
  }
  if (t.length > MAX_JD_CHARS) {
    return { ok: false, reason: "too-long", error: "That job description is too long to store. Paste the posting itself, not the whole careers page." };
  }
  return { ok: true, text: t };
}
