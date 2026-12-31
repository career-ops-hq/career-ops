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

/** No saved free text yet (including files-only initialization). Block H is not saved. */
export const NO_ANSWERS = "";

/**
 * The revision a report has once these questions are saved. They are written and
 * read back by the core, in memory, because it changes some text on the way
 * ("Not recorded." comes back blank, CRLF as LF, spaces in a question collapse).
 *
 * @param {Record<string, Function> | null} core The loaded application-answers.mjs.
 * @param {Array<{question: string, answer?: string}> | undefined} questions
 * @returns {string}
 */
export function savedRevision(core, questions) {
  if (!Array.isArray(questions)) return NO_ANSWERS;
  try {
    const { freeText } = core.parseApplicationAnswersSection(core.upsertApplicationAnswersSection("", { freeText: questions }));
    return createHash("sha256").update(JSON.stringify(freeText.map((q) => [q.question, q.answer]))).digest("hex");
  } catch {
    return NO_ANSWERS; // a missing or older core: save without the check, as before
  }
}

/**
 * The revision of the answers saved in a report. Taken from the core parser and
 * not from the list the panel shows, which is cut to the panel's limits: an
 * answer the CLI added past those limits is a change too. A section edited by
 * hand gets the revision of the same answers written by the core, which leaves
 * such a section as it is when nothing else changed.
 *
 * @param {Record<string, Function> | null} core
 * @param {string} report The report's full markdown.
 * @returns {string}
 */
export function answersRevision(core, report) {
  try {
    const snapshot = core?.parseApplicationAnswersSection?.(report);
    const questions = snapshot?.freeText;
    // Only a pristine first snapshot proves that no questions were removed.
    // Compare through the core's section identity rather than trusting its
    // lenient history parser: damaged or deleted history must fail closed.
    if (questions?.length === 0 && typeof core?.applicationAnswersSectionIdentity === "function" &&
        core.applicationAnswersSectionIdentity(report) ===
          core.applicationAnswersSectionIdentity(core.upsertApplicationAnswersSection("", snapshot))) {
      return NO_ANSWERS;
    }
    return savedRevision(core, questions);
  } catch {
    return NO_ANSWERS; // readAnswersSection marks this section unreadable, so no save replaces it
  }
}

/**
 * Whether a save based on `base` would replace answers the page never showed.
 *
 * No `base` means the caller does not say what it read, and is not checked. A
 * report with no saved section has nothing to replace. A saved empty list has
 * its own revision, so an old page cannot restore questions deliberately removed.
 * One that already holds
 * exactly these questions is not a conflict either: that is a retry whose first
 * reply was lost.
 *
 * @param {{current: string, base?: string, sent: string}} opts `current` is the
 *   report's revision, `sent` the savedRevision of the list being saved.
 * @returns {boolean}
 */
export function answersMovedOn({ current, base, sent }) {
  return base !== undefined && current !== NO_ANSWERS && current !== base && current !== sent;
}
