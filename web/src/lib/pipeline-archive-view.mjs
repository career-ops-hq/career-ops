/**
 * Pure rules for how the pipeline view treats archived rows. They live here,
 * not in pipeline-view.tsx, so node --test can assert them.
 */
import { applicationKey } from "./pipeline-status.mjs";
import { listedRows } from "./pipeline-freshness.mjs";

/** Most keys one archive request may carry. Lives here, not in pipeline-archive.mjs,
 * because the client component imports it and that module uses node:fs. */
export const ARCHIVE_MAX_KEYS = 5000;

/** Optimistic update of the archived key list after an archive/restore click.
 * @param {string[]} current
 * @param {{ keys: string[], archived: boolean }} change
 * @returns {string[]}
 */
export function applyArchiveChange(current, change) {
  return change.archived
    ? [...new Set([...current, ...change.keys])]
    : current.filter((key) => !change.keys.includes(key));
}

/** @template {object} T @param {T[]} rows @param {Set<string>} archived @returns {T[]} */
export function activeRows(rows, archived) {
  return rows.filter((r) => !archived.has(applicationKey(/** @type {any} */ (r))));
}

/** @template {object} T @param {T[]} rows @param {Set<string>} archived @returns {T[]} */
export function archivedRows(rows, archived) {
  return rows.filter((r) => archived.has(applicationKey(/** @type {any} */ (r))));
}

/** Rows the ARCHIVED tab lists, and so the number its badge shows: the same
 * closed-posting rule as the table, or the badge can read 1 above an empty list.
 * @template {{n: string, status: string}} T
 * @param {T[]} rows @param {Set<string>} archived
 * @param {Record<string, string>} hidden @param {boolean} showHidden
 * @returns {T[]}
 */
export function archivedTabRows(rows, archived, hidden, showHidden) {
  return listedRows(archivedRows(rows, archived), hidden, "ARCHIVED", showHidden);
}

/** Split a selection into batches the API accepts.
 * @template T @param {T[]} items @param {number} size @returns {T[][]}
 */
export function inBatches(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
