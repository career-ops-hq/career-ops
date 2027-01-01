import { PIPELINE_TABS } from "./pipeline-navigation.mjs";
import { scoreNum } from "./report-sections.mjs";
import { scoreLegend } from "./score-claims.mjs";

/**
 * One plain sentence per pipeline tab. The tab names are the tracker's own
 * status words, so the sentence says what the word means for the reader.
 * `tests/lib/pipeline-legend.test.mjs` fails when a tab has no entry.
 */
export const TAB_MEANING = Object.freeze({
  INBOX: "Roles the scans found that have no score yet. Score them, save them, or skip them.",
  ALL: "Every active role in the tracker. Skipped and discarded roles are left out, and so is an evaluated or speculative role whose posting has closed. The Show button adds those back.",
  EVALUATED: "Scored, with a report. Waiting for your decision: apply or discard.",
  SPECULATIVE: "A pitch you sent for a role that has no posting.",
  APPLIED: "You sent the application.",
  RESPONDED: "The company replied. No interview yet.",
  ASSESSMENT: "An online test or screening step.",
  INTERVIEW: "You are interviewing.",
  OFFER: "You have an offer.",
  HIRED: "You took the job.",
  REJECTED: "The company said no.",
  TIMEOUT: "No response for over 6 months after applying.",
  OFFLINE: "The posting went offline or closed after applying.",
  DISCARDED: "You passed on it, or the posting closed.",
  SKIP: "The evaluation found it does not fit, often on a dealbreaker. No action needed.",
  OTHER: "Rows whose status is not one of the standard words.",
  ARCHIVED: "Rows you put away from the ALL tab. Their status and report are unchanged. Unarchive brings them back.",
});

/** @param {string} tab */
export function tabMeaning(tab) {
  return TAB_MEANING[tab] ?? "";
}

/**
 * Stage tabs with no rows, which the tab strip folds away until asked for.
 * INBOX, ALL and ARCHIVED always show. The active tab always shows.
 *
 * @param {Record<string, number>} counts  rows per tab
 * @param {string} active
 * @returns {string[]}
 */
export function emptyStageTabs(counts, active) {
  return PIPELINE_TABS.filter((tab) => tab !== "INBOX" && tab !== "ALL" && tab !== "OTHER" && tab !== "ARCHIVED" && tab !== active && !(counts[tab] > 0));
}

/** The score scale as one sentence. */
export function scoreLegendSentence() {
  return scoreLegend().map((band) => `${band.range} is ${band.label.toLowerCase()}`).join(", ");
}

/**
 * What a score cell shows. A tracker row can hold a number ("4.1/5"), a
 * letter grade, or nothing usable ("N/A", "-", empty) when the role was
 * stopped at a gate (a dealbreaker) before it got a score.
 *
 * @param {string | null | undefined} score
 * @returns {{scored: boolean, text: string}}
 */
export function scoreCell(score) {
  const text = String(score ?? "").trim();
  if (!Number.isNaN(scoreNum(text)) || /^[A-F][+-]?$/i.test(text)) return { scored: true, text };
  return { scored: false, text: "No score" };
}

/** Key text and tooltip for a row with no evaluation score. */
export const NO_SCORE_KEY = "means the role has no evaluation score. Roles stopped before scoring, such as on a dealbreaker, also show it.";
export const NO_SCORE_TITLE = "No evaluation score. A role stopped before scoring also shows this.";
