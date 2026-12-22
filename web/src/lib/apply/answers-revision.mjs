/**
 * answers-revision.mjs - tell whether a report's saved answers changed since a
 * page read them.
 *
 * A save carries the whole list of questions, so a page that loaded before
 * another tab (or the CLI `apply` mode) saved would replace what it never
 * showed. Each save therefore names the revision it started from.
 *
 * Plain .mjs with no alias imports, same reason as questions.mjs.
 */

import { createHash } from "node:crypto";

/** The revision of a report with no saved answers. Block H drafts are not saved. */
export const NO_ANSWERS = "";

const hashOf = (questions) =>
  createHash("sha256")
    .update(JSON.stringify(questions.map((q) => [String(q.question ?? "").trim(), String(q.answer ?? "").trim()])))
    .digest("hex");

/**
 * @param {{source?: string, freeText?: Array<{question: string, answer?: string}>}} stored
 *   What readAnswersSection returned.
 * @returns {string}
 */
export function answersRevision(stored) {
  return stored.source === "saved" ? hashOf(stored.freeText ?? []) : NO_ANSWERS;
}

/**
 * Whether a save based on `base` would replace answers the page never showed.
 *
 * No `base` means the caller does not say what it read, and is not checked. A
 * report with no saved answers has nothing to replace. One that already holds
 * exactly these questions is not a conflict either: that is a retry whose first
 * reply was lost.
 *
 * @param {{stored: Parameters<typeof answersRevision>[0], base?: string, questions: Array<{question: string, answer?: string}>}} opts
 * @returns {boolean}
 */
export function answersMovedOn({ stored, base, questions }) {
  if (base === undefined) return false;
  const current = answersRevision(stored);
  return current !== NO_ANSWERS && current !== base && current !== hashOf(questions);
}
