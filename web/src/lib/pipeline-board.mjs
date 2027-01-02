/**
 * pipeline-board.mjs — pure grouping and timeline ordering helpers for the
 * /pipeline Kanban and Timeline display modes.
 */

import { statusToken } from "./pipeline-sankey.mjs";

export const PIPELINE_DISPLAY_MODES = /** @type {const} */ (["table", "kanban", "timeline"]);

/**
 * How /pipeline shows the tracker, read from `?view=` so a reload, a shared
 * link and the way back from a role keep it.
 * @param {string | string[] | null | undefined} raw
 * @returns {(typeof PIPELINE_DISPLAY_MODES)[number]}
 */
export function pipelineViewMode(raw) {
  const value = String((Array.isArray(raw) ? raw[0] : raw) ?? "").toLowerCase();
  return PIPELINE_DISPLAY_MODES.find((mode) => mode === value) ?? "table";
}

/** Statuses that end an application. They share the board's Closed column. */
const CLOSED_STATUSES = new Set(["REJECTED", "TIMEOUT", "OFFLINE", "DISCARDED", "SKIP"]);

/** Whether the Closed column holds a row with this status. A blank one is in
 * Other, although statusToken reads it as Discarded. @param {string} status */
export function isClosedStatus(status) {
  return String(status || "").trim() !== "" && CLOSED_STATUSES.has(statusToken(status));
}

/**
 * The tab whose rows a view works from. The board shows every stage, so it
 * ignores the tab. Only the table can show the inbox: its postings are not in
 * the tracker yet.
 * @template {string} T
 * @param {T} tab
 * @param {(typeof PIPELINE_DISPLAY_MODES)[number]} mode
 * @returns {T | "ALL"}
 */
export function shownTab(tab, mode) {
  return mode === "kanban" || (mode === "timeline" && tab === "INBOX") ? "ALL" : tab;
}

/**
 * Group filtered applications by canonical tracker status columns, with every
 * ending in one `"Closed"` column where the first of them would stand.
 * Uses `statusToken` from `pipeline-sankey.mjs` so aliases such as
 * `"screening"` and dated cells like `"Aplicado 2026-08-20"` map into their
 * canonical stages, matching the pipeline tabs, while genuinely custom or blank
 * values remain visible and editable in an `"Other"` group on the Kanban board.
 *
 * @template {{ status?: string }} T
 * @param {readonly T[]} apps
 * @param {readonly string[]} canonicalStates
 * @returns {{ stage: string; isClosed: boolean; isOther: boolean; apps: T[] }[]}
 */
export function groupApplicationsByStatus(apps, canonicalStates) {
  /** @type {{ stage: string; isClosed: boolean; isOther: boolean; apps: T[] }[]} */
  const columns = [];
  const byKey = new Map();
  for (const state of canonicalStates) {
    const key = statusToken(state);
    const isClosed = CLOSED_STATUSES.has(key);
    let column = isClosed ? columns.find((col) => col.isClosed) : undefined;
    if (!column) {
      column = { stage: isClosed ? "Closed" : state, isClosed, isOther: false, apps: [] };
      columns.push(column);
    }
    byKey.set(key, column);
  }
  const otherApps = /** @type {T[]} */ ([]);

  for (const app of Array.isArray(apps) ? apps : []) {
    const raw = String(app?.status || "").trim();
    const normalized = raw ? statusToken(raw) : "";
    const target = normalized ? byKey.get(normalized) : undefined;
    if (target) {
      target.apps.push(app);
    } else {
      otherApps.push(app);
    }
  }

  if (otherApps.length > 0) {
    columns.push({ stage: "Other", isClosed: false, isOther: true, apps: otherApps });
  }
  return columns;
}

/**
 * Order applications chronologically newest-first using `appliedDate` when set,
 * falling back to evaluation `date`. Undated rows stay at the end preserving
 * their relative order.
 *
 * @template {{ appliedDate?: string; date?: string }} T
 * @param {readonly T[]} apps
 * @returns {T[]}
 */
export function timelineApplications(apps) {
  if (!Array.isArray(apps)) return [];
  return [...apps].sort((a, b) => {
    const da = (a?.appliedDate || a?.date || "").trim();
    const db = (b?.appliedDate || b?.date || "").trim();
    if (!da && !db) return 0;
    if (!da) return 1;
    if (!db) return -1;
    return db.localeCompare(da);
  });
}
