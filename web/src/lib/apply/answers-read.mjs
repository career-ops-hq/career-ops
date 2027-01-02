/**
 * answers-read.mjs - read a report's `## Application Answers` section for the job page.
 *
 * This is the read half of the panel's save safety, extracted from the route so
 * it can be tested: the route owns fs and the dynamic import of the user's
 * checkout, this module owns what the bytes mean.
 *
 * The display and the save disagree about how much trust a partial read earns.
 * The panel shows an editable page, so a section with one bad line should still
 * render the lines that are fine: the parse is the lenient default. But
 * `upsertApplicationAnswersSection` REPLACES the whole section on save, so the
 * parts that could not be read would be deleted by the next save. The strict
 * reader exists for exactly this refusal (modes/apply.md already refuses the
 * same section), so readability for saving is a strict parse: one unreadable
 * entry and `readable` is false, `mayReplaceSection` refuses, and the candidate
 * keeps their section. A refused save is recoverable; a replaced one is not.
 *
 * Plain .mjs and one relative import, same reason as questions.mjs: `web/`'s
 * test runner is `node --test tests/**\/*.test.mjs`, so a .ts file or one
 * reaching through the `@/` alias cannot be tested at all.
 */

import { pastLimit, sanitizeQuestions } from "./questions.mjs";

/**
 * The section heading, matched here rather than through the core module.
 *
 * The whole point of this check is to work when the core reader does not, so it
 * cannot go through it. One anchored line, the same one
 * `parseApplicationAnswersSection` looks for.
 */
export const ANSWERS_SECTION_HEADING = /^## Application Answers\s*$/m;

const EMPTY_REST = { selections: [], fieldValues: [], files: [] };

/**
 * Coerce an untrusted list into questions with a definite (possibly empty)
 * answer, so nothing downstream has to keep testing for `undefined`.
 */
function asQuestions(raw) {
  return sanitizeQuestions(raw).map((q) => ({ ...q, answer: q.answer ?? "" }));
}

/**
 * Read the stored section through the core parser, the module that owns the format.
 *
 * @param {Record<string, Function> | null} mod The loaded application-answers.mjs,
 *   or null when the import failed. An older checkout can still be written to
 *   while exporting no reader; that is a normal, expected state, and it is
 *   exactly the state in which a save must not replace what it could not read.
 * @param {string} text The report's full markdown.
 * @returns {{
 *   present: boolean,
 *   readable: boolean,
 *   date: string,
 *   state: string,
 *   freeText: Array<{question: string, answer: string}>,
 *   source?: "saved" | "block-h",
 *   pastLimit: string,
 *   rest: {selections: unknown[], fieldValues: unknown[], files: unknown[]},
 * }} `readable` says whether the core understood the whole section. `pastLimit`
 *   says what `freeText` leaves out of a saved section because the panel is
 *   capped, "" when it is complete. Either one stops a save (mayReplaceSection).
 */
export function readAnswersSection(mod, text) {
  const blank = { present: false, readable: true, date: "", state: "", freeText: [], pastLimit: "", rest: EMPTY_REST };

  if (!mod?.parseApplicationAnswersSection) {
    return { ...blank, readable: false, present: ANSWERS_SECTION_HEADING.test(text) };
  }

  try {
    const parsed = mod.parseApplicationAnswersSection(text);
    if (parsed) {
      // The strict pass is not a second opinion about the same read. The lenient
      // result above is for the screen; the strict result is for the save. One
      // unreadable entry flips `readable`, and the save is refused while the
      // page still shows every line that parsed.
      let readable = true;
      try {
        mod.parseApplicationAnswersSection(text, { strict: true });
      } catch {
        readable = false;
      }
      return {
        present: true,
        readable,
        date: String(parsed.date ?? ""),
        state: String(parsed.state ?? ""),
        freeText: asQuestions(parsed.freeText),
        source: "saved",
        pastLimit: pastLimit(parsed.freeText),
        rest: {
          selections: Array.isArray(parsed.selections) ? parsed.selections : [],
          fieldValues: Array.isArray(parsed.fieldValues) ? parsed.fieldValues : [],
          files: Array.isArray(parsed.files) ? parsed.files : [],
        },
      };
    }
    // Nothing saved yet. The evaluation may already have drafted answers in
    // Block H, and modes/apply.md treats those as a legitimate base for a real
    // application, so seed from them rather than showing an empty page. Nothing
    // is written until the user saves, which is why `source` is reported back:
    // the panel labels seeded content as a suggestion, not a record.
    //
    // Optional call, not an oversight. This module is imported from the user's
    // own checkout at runtime, which may predate the Block H reader; seeding is
    // then simply skipped.
    const draft = mod.parseDraftAnswersBlockH?.(text);
    const seeded = asQuestions(draft?.freeText);
    if (seeded.length > 0) {
      return { ...blank, freeText: seeded, source: "block-h" };
    }
    // Read cleanly, and there is genuinely no section yet. The first save creates
    // one, which destroys nothing.
    return blank;
  } catch {
    return { ...blank, readable: false, present: ANSWERS_SECTION_HEADING.test(text) };
  }
}
