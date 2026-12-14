/**
 * pipeline-board.mjs — pure grouping and timeline ordering helpers for the
 * /pipeline Kanban and Timeline display modes.
 */

import { statusToken } from "./pipeline-sankey.mjs";

export const PIPELINE_DISPLAY_MODES = ["table", "kanban", "timeline"];

/**
 * Group filtered applications by canonical tracker status columns.
 * Uses `statusToken` from `pipeline-sankey.mjs` so aliases such as
 * `"screening"` and dated cells like `"Aplicado 2026-08-20"` map into their
 * canonical stages, matching the pipeline tabs, while genuinely custom or blank
 * values remain visible and editable in an `"Other"` group on the Kanban board.
 *
 * @template {{ status?: string }} T
 * @param {readonly T[]} apps
 * @param {readonly string[]} canonicalStates
 * @returns {{ stage: string; isOther: boolean; apps: T[] }[]}
 */
export function groupApplicationsByStatus(apps, canonicalStates) {
  const columns = canonicalStates.map((stage) => ({
    stage,
    key: statusToken(stage),
    isOther: false,
    apps: /** @type {T[]} */ ([]),
  }));
  const byKey = new Map(columns.map((col) => [col.key, col]));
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

  const result = columns.map(({ stage, isOther, apps: colApps }) => ({
    stage,
    isOther,
    apps: colApps,
  }));
  if (otherApps.length > 0) {
    result.push({ stage: "Other", isOther: true, apps: otherApps });
  }
  return result;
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
