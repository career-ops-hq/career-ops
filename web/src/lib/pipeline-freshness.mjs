// Which tracker rows the pipeline table hides by default. The All tab lists
// active rows only: no Skip, no Discarded, and no row whose posting is
// confirmed closed. The stage tabs hide closed postings. The Discarded and Skip
// tabs list every row, and the table's toggle lists hidden rows on the others.
// Pure: the server page reads the files and passes each row's age facts
// (awaiting-age.mjs) in.

import { statusToken } from "./pipeline-sankey.mjs";

// The liveness sweep stamps this note when it moves an expired row to Discarded.
const CLOSED_NOTE = /\bposting closed \d{4}-\d{2}-\d{2}\b/i;

// Rows that are still only a decision. Applied and later stages, and Rejected,
// are a record of what happened and are never hidden as closed.
const UNAPPLIED = new Set(["EVALUATED", "SPECULATIVE", "DISCARDED", "SKIP"]);
const OPEN_DECISION = new Set(["EVALUATED", "SPECULATIVE"]);

/** Statuses the All tab leaves out; their own tabs list them. */
const INACTIVE = new Set(["DISCARDED", "SKIP"]);

/** True when a row's status can be hidden as closed, so its facts are worth reading. */
export function hideableStatus(status) {
  return UNAPPLIED.has(statusToken(status));
}

/** True when the row is an open decision, the only kind whose report URL is read. */
export function openDecisionStatus(status) {
  return OPEN_DECISION.has(statusToken(status));
}

/**
 * @param {{status: string, notes?: string}} row
 * @param {{open: {state: string}}|null|undefined} age
 * @returns {"closed"|null}
 */
export function rowHiddenReason(row, age) {
  if (!hideableStatus(row.status)) return null;
  return CLOSED_NOTE.test(row.notes ?? "") || age?.open?.state === "closed" ? "closed" : null;
}

/** @param {string} tab */
export function tabHidesRows(tab) {
  return !INACTIVE.has(tab);
}

/**
 * True when the hidden map hides the row. A status saved since the map was
 * built can make the row unhideable, so the map entry no longer applies.
 * @param {{n: string, status: string}} row
 * @param {Record<string, string>} hidden row number -> reason
 */
export function isHiddenRow(row, hidden) {
  return Boolean(hidden[row.n]) && hideableStatus(row.status);
}

/**
 * Rows a tab lists, given the hidden map and the toggle.
 * @template {{n: string, status: string}} T
 * @param {T[]} rows
 * @param {Record<string, string>} hidden row number -> reason
 * @param {string} tab
 * @param {boolean} showHidden
 * @returns {T[]}
 */
export function listedRows(rows, hidden, tab, showHidden) {
  if (showHidden || !tabHidesRows(tab)) return rows;
  return rows.filter((r) => !isHiddenRow(r, hidden) && (tab !== "ALL" || !INACTIVE.has(statusToken(r.status))));
}

/**
 * Rows the Kanban board lists. It has a column for every stage, so each row
 * follows its own stage tab: skipped and discarded rows always show, and an
 * open decision whose posting closed shows only with the toggle.
 * @template {{n: string, status: string}} T
 * @param {T[]} rows
 * @param {Record<string, string>} hidden row number -> reason
 * @param {boolean} showHidden
 * @returns {T[]}
 */
export function boardRows(rows, hidden, showHidden) {
  if (showHidden) return rows;
  return rows.filter((r) => !isHiddenRow(r, hidden) || INACTIVE.has(statusToken(r.status)));
}
