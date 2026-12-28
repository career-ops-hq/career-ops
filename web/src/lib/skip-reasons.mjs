/**
 * Why the user skipped a posting, one JSON object per line in
 * data/learning/skip-reasons.jsonl (user layer).
 *
 * Capture only. Nothing here writes a rule: reading the reasons and proposing
 * one stays with the `retro` mode and its `learn.mjs` gate.
 *
 * `text` holds the user's own words. `picks` holds ids they clicked, from
 * templates/discard-reasons.yml. They are separate fields because a click is
 * not a quote.
 *
 * A posting has at most one entry. Undo removes it, so a reason the user took
 * back is not left on disk. A line this file cannot read is kept as it is.
 */
import fs from "node:fs";
import path from "node:path";
import { acquireDirLock, releaseOrWarn } from "./core/dir-lock.mjs";
import { loadYaml } from "./core/yaml-document.mjs";

export const SKIP_REASONS_FILE = "data/learning/skip-reasons.jsonl";
// The lock learn.mjs takes, so one lock covers data/learning/.
const LOCK_DIR = "data/learning/.lock";
export const MAX_REASON_LENGTH = 500;

/** @typedef {{ id: string, label: string }} SkipPick */
/** @typedef {{ text: string, picks: string[], company: string, role: string }} SkipReason */

/**
 * The quick picks, read from the core's list so there is only one. A missing or
 * malformed file gives none: the text field still works.
 *
 * @param {string} codeRoot
 * @returns {SkipPick[]}
 */
export function loadSkipPicks(codeRoot) {
  let parsed;
  try {
    parsed = /** @type {{ reasons?: unknown } | null} */ (loadYaml(fs.readFileSync(path.join(/* turbopackIgnore: true */ codeRoot, "templates", "discard-reasons.yml"), "utf8")));
  } catch {
    return [];
  }
  const reasons = Array.isArray(parsed?.reasons) ? parsed.reasons : [];
  return reasons.flatMap((reason) => {
    if (typeof reason?.id !== "string" || !reason.id) return [];
    return [{ id: reason.id, label: typeof reason.label === "string" && reason.label ? reason.label : reason.id }];
  });
}

/** @param {unknown} value @param {number} max */
const line = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

/**
 * Keep what a request may store: text on one line, and only ids the core lists.
 *
 * @param {unknown} raw
 * @param {SkipPick[]} known
 * @returns {SkipReason | null} null when there is no reason to store
 */
export function cleanSkipReason(raw, known) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { text, picks, company, role } = /** @type {Record<string, unknown>} */ (raw);
  const wanted = new Set(Array.isArray(picks) ? picks : []);
  const reason = {
    text: line(text, MAX_REASON_LENGTH),
    picks: known.filter((pick) => wanted.has(pick.id)).map((pick) => pick.id),
    company: line(company, 200),
    role: line(role, 200),
  };
  return reason.text || reason.picks.length > 0 ? reason : null;
}

/**
 * The file's text without the entry for `url`, and with `entry` added when given.
 *
 * @param {string} text
 * @param {string} url
 * @param {object | null} entry
 */
export function replaceSkipReason(text, url, entry) {
  const kept = text.split("\n").filter((raw) => {
    if (!raw.trim()) return false;
    try {
      return JSON.parse(raw)?.url !== url;
    } catch {
      return true;
    }
  });
  if (entry) kept.push(JSON.stringify(entry));
  return kept.length > 0 ? `${kept.join("\n")}\n` : "";
}

/**
 * Store the reason for one posting, or remove it when `reason` is null.
 *
 * @param {string} root data root
 * @param {string} url
 * @param {SkipReason | null} reason
 * @param {{ today: string, write: (file: string, text: string) => void, timeoutMs?: number }} options
 */
export async function saveSkipReason(root, url, reason, { today, write, timeoutMs = 5_000 }) {
  const file = path.join(/* turbopackIgnore: true */ root, SKIP_REASONS_FILE);
  const read = () => {
    try {
      return fs.readFileSync(file, "utf8");
    } catch (error) {
      // Only a missing file is empty. Anything else must not be overwritten.
      if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return "";
      throw error;
    }
  };
  // Most undos have nothing stored for this posting. They need no folder and no lock.
  if (!reason) {
    const text = read();
    if (replaceSkipReason(text, url, null) === text) return;
  }
  const lock = await acquireDirLock(path.join(/* turbopackIgnore: true */ root, LOCK_DIR), { timeoutMs, retryMs: 50, staleMs: 30_000, createParent: true });
  try {
    const before = read();
    const after = replaceSkipReason(before, url, reason && { url, date: today, ...reason });
    if (after !== before) write(file, after);
  } finally {
    releaseOrWarn(lock);
  }
}
