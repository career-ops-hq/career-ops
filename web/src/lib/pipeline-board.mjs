/**
 * pipeline-board.mjs — pure grouping and timeline ordering helpers for the
 * /pipeline Kanban and Timeline display modes.
 */

export const PIPELINE_DISPLAY_MODES = ["table", "kanban", "timeline"];

/**
 * Group filtered applications by canonical tracker status columns.
 * Applications whose status does not match any canonical state (for example
 * custom values like "Screening" or empty status) are placed in an "Other"
 * group so they remain visible and editable on the Kanban board.
 *
 * @template {{ status?: string }} T
 * @param {readonly T[]} apps
 * @param {readonly string[]} canonicalStates
 * @returns {{ stage: string; isOther: boolean; apps: T[] }[]}
 */
export function groupApplicationsByStatus(apps, canonicalStates) {
  const columns = canonicalStates.map((stage) => ({
    stage,
    key: stage.toLowerCase(),
    isOther: false,
    apps: /** @type {T[]} */ ([]),
  }));
  const byKey = new Map(columns.map((col) => [col.key, col]));
  const otherApps = /** @type {T[]} */ ([]);

  for (const app of Array.isArray(apps) ? apps : []) {
    const normalized = String(app?.status || "").trim().toLowerCase();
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
