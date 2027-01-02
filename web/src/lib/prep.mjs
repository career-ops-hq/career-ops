// Pure helpers for the Preparation page (viewer + prep checklist). No Node
// imports: client components use these, so they must bundle for the browser.
// Server-only path/file helpers live in safe-path.mjs and json-file.mjs.

/** Markdown task items (`- [ ] text` / `- [x] text`) in a document. */
export function parseTaskItems(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^\s*[-*+]\s+\[( |x|X)\]\s+(.*)$/);
    if (m) out.push({ text: m[2], done: m[1] !== " " });
  }
  return out;
}

/** Stable key for a ticked item: file + (trimmed, capped) text. */
export function tickKey(file, text) {
  return `${file}::${String(text).trim().slice(0, 120)}`;
}

/** Done count; a saved tick overrides what the markdown itself says. */
export function countDone(file, items, ticks) {
  return items.filter((i) => ticks[tickKey(file, i.text)] ?? i.done).length;
}

export const MAX_TASK_TEXT = 300;

/**
 * The most a saved progress state may weigh: its compact JSON, in UTF-8 bytes,
 * the same bytes the viewer sends. Measured, not derived from the task limits
 * below, because a character can take 1 to 6 bytes once encoded and escaped,
 * and the keys (company slugs, `file::text` ticks) count toward it too.
 * 8 MiB is about 22,500 full-length ASCII tasks, or 8,600 in CJK.
 */
export const PROGRESS_STATE_MAX_BYTES = 8 * 1024 * 1024;

/** Room on top of the state limit for the edit a save carries. */
export const PROGRESS_EDIT_BYTES = 1024 * 1024;

/**
 * The state limit for one save: PROGRESS_STATE_MAX_BYTES, or the size of the
 * state already saved when that is larger (progress saved before the limit
 * existed), so a state the GET returns can always be saved again. Pass the
 * saved state's progressBytes, not the file size, so pretty-printing never
 * grows the allowance.
 * @param {number} savedStateBytes progressBytes of the saved state, 0 when there is none
 */
export function progressStateLimit(savedStateBytes) {
  return Math.max(PROGRESS_STATE_MAX_BYTES, savedStateBytes);
}

/**
 * Compact JSON size of a state, in UTF-8 bytes, counting every tick and every
 * task's `done` at its longer spelling (`false`). Re-ticking or unticking a box
 * already ticked once, and a task's `done` flag, therefore never change the
 * measure, so those saves can't shrink or grow the allowance the next save
 * gets. The first tick of a guide item adds a key and grows the measure like
 * any other addition, so on a state already at its limit (including a
 * grandfathered one) that first tick is refused.
 */
export function progressBytes(state) {
  const ticks = Object.fromEntries(Object.keys(state.ticks || {}).map((k) => [k, false]));
  const tasks = Object.fromEntries(
    Object.entries(state.tasks || {}).map(([c, list]) => [c, list.map((t) => ({ ...t, done: false }))]),
  );
  return new TextEncoder().encode(JSON.stringify({ ticks, tasks })).length;
}

/** True when a saved task is longer than the limit. The API refuses such input
 *  instead of shortening it, so a save never loses part of what the user typed. */
export function hasOversizedTask(raw) {
  const tasks = raw && typeof raw === "object" && raw.tasks && typeof raw.tasks === "object" ? Object.values(raw.tasks) : [];
  return tasks.some((list) => Array.isArray(list) && list.some((t) => t && typeof t.text === "string" && t.text.length > MAX_TASK_TEXT));
}

const MAX_TASKS = 200;
const MAX_COMPANIES = 500;
const hasTasks = (list) => Array.isArray(list) && list.length > 0;

/** Why these task lists can't be kept whole, or "". Refused for the same
 *  reason: dropping the last one would lose a task the page shows as saved. */
export function taskLimitError(raw) {
  const tasks = raw && typeof raw === "object" && raw.tasks && typeof raw.tasks === "object" ? Object.values(raw.tasks) : [];
  if (tasks.some((list) => Array.isArray(list) && list.length > MAX_TASKS)) return `A company can have at most ${MAX_TASKS} tasks. Remove one first.`;
  // A company whose last task was removed keeps an empty list, which must not take a place from one with tasks.
  return tasks.filter(hasTasks).length > MAX_COMPANIES ? `Tasks can be kept for at most ${MAX_COMPANIES} companies.` : "";
}

/** Coerce untrusted JSON into { ticks, tasks }. Never throws. */
export function normalizeProgress(raw) {
  const out = { ticks: {}, tasks: {} };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  if (raw.ticks && typeof raw.ticks === "object" && !Array.isArray(raw.ticks)) {
    let kept = 0;
    for (const [k, v] of Object.entries(raw.ticks)) {
      if (kept >= 5000) break;
      if (typeof v === "boolean" && k !== "__proto__") {
        out.ticks[k] = v;
        kept += 1;
      }
    }
  }
  if (raw.tasks && typeof raw.tasks === "object" && !Array.isArray(raw.tasks)) {
    const lists = Object.entries(raw.tasks);
    // Empty lists last, so only they are dropped when taskLimitError() finds nothing to refuse.
    const kept = [...lists.filter(([, list]) => hasTasks(list)), ...lists.filter(([, list]) => !hasTasks(list))].slice(0, MAX_COMPANIES);
    for (const [company, list] of kept) {
      if (!Array.isArray(list) || company === "__proto__") continue; // never let a key reach the prototype
      out.tasks[company] = list
        .filter((t) => t && typeof t.id === "string" && typeof t.text === "string")
        .slice(0, MAX_TASKS)
        .map((t) => ({ id: t.id.slice(0, 40), text: t.text.slice(0, MAX_TASK_TEXT), done: t.done === true }));
    }
  }
  return out;
}

// Viewer paths are root-prefixed: `output/<…>` or `interview-prep/<file>.md`.

/** Does this file belong to the company `slug`? A folder `output/<slug>/…`, or a
 *  file whose name carries the slug as a whole token (`cv-…-acme-….pdf`,
 *  `interview-prep/acme-backend-engineer.md`), so "meta" never matches "metabase". */
export function matchesCompany(path, slug) {
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) return false; // slugs are lowercase tokens joined by "-"
  const parts = path.split("/");
  if (parts[0] === "output" && parts.length > 2) return parts[1] === slug;
  const name = parts[parts.length - 1].toLowerCase();
  return new RegExp(`(^|[^a-z0-9])${slug}([^a-z0-9]|$)`).test(name);
}

/** The most useful file for a company: its interview prep, then its evaluation, then any. */
export function pickForCompany(paths, slug) {
  const mine = paths.filter((p) => matchesCompany(p, slug));
  const base = (p) => p.split("/").pop();
  return (
    mine.find((p) => base(p) === "interview-prep.md") ??
    mine.find((p) => p.startsWith("interview-prep/")) ??
    mine.find((p) => base(p) === "evaluation.md") ??
    mine[0] ??
    null
  );
}
