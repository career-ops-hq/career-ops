// Text typed into an editor and not saved yet, kept in this browser tab so that
// opening another page does not lose it. The CV page, the application answers
// and the template editor all keep it here, as {base, content}: `base` names the
// saved version the text was typed over.
import { draftFromStore } from "./cv-editor-state.mjs";

/** Where text goes that was typed over a version that is no longer the saved one. */
const leftKey = (key) => `${key}.left`;

/** @param {"cv" | "cover"} kind @param {string} name */
export const templateDraftKey = (kind, name) => `career-ops.template-draft.${kind}.${name}`;

/**
 * The report's file name and not its number: a number can be used again for another job.
 * @param {string} file
 */
export const answersDraftKey = (file) => `career-ops.answers-draft.${file}`;

/** @param {string} key */
export function readDraft(key) {
  try {
    return draftFromStore(JSON.parse(sessionStorage.getItem(key) ?? "null"));
  } catch {
    return null;
  }
}

/**
 * Null removes the draft. Storage that is full or blocked is left as it is.
 * @param {string} key
 * @param {{base: string, content: string} | null} draft
 */
export function writeDraft(key, draft) {
  try {
    if (!draft) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(draft));
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

/**
 * What was typed here before, once the saved version has loaded.
 *
 * A draft typed over that same version goes back into the editor (`content`).
 * One typed over another version must not cover what was saved since, so it is
 * only shown beside it (`left`), until the user throws it away.
 *
 * @param {string} key
 * @param {string} base The saved version that just loaded.
 * @param {(content: string) => string} unsaved The part of a draft the saved
 *   version does not hold, as text to read. "" when it holds all of it.
 * @returns {{content: string | null, left: string}}
 */
export function openDraft(key, base, unsaved) {
  const draft = readDraft(key);
  const left = readDraft(leftKey(key))?.content ?? "";
  if (!draft || draft.base === base) return { content: draft?.content ?? null, left };
  const more = unsaved(draft.content);
  const all = left.includes(more) ? left : [left, more].filter(Boolean).join("\n\n");
  // Removed first, so that moving a long text does not need room for it twice.
  writeDraft(key, null);
  if (all) writeDraft(leftKey(key), { base: "", content: all });
  return { content: null, left: all };
}

/** @param {string} key */
export const dropLeft = (key) => writeDraft(leftKey(key), null);

/** @param {string} key */
export const hasDraft = (key) => readDraft(key) !== null || readDraft(leftKey(key)) !== null;
