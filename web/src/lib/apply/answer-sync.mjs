/**
 * answer-sync.mjs - keep the screen, the request in flight, and the report in step.
 *
 * Drafting runs a CLI planner and is allowed up to 320 seconds (see the route's
 * maxDuration). The answer boxes stay editable for all of it, which is the point:
 * a candidate who already knows the answer to question three should not have to
 * sit and watch. The request, though, carried a snapshot of the list taken when
 * they pressed the button, and the response is that snapshot with the blanks
 * filled. Assigning it straight into state replaced everything typed in the
 * meantime with the older text, silently, at the moment the draft landed - which
 * is precisely when the candidate has stopped watching the screen.
 *
 * Two functions, both pure, because both answers are claims the UI makes about
 * data it does not hold:
 *
 * - `mergeDraftedAnswers` - the candidate's keystrokes win. An answer that
 *   changed since it was sent keeps the newer text; only the ones still identical
 *   to what was sent take the drafted version.
 * - `sameAnswers` - whether the list on screen is still the list on disk. This is
 *   what the Save button's "Saved" state means, and deriving it from a comparison
 *   rather than a boolean flag is what stops the flag going stale: there is no
 *   edit path that can forget to clear it, and an edit typed and then undone
 *   correctly goes back to saved.
 *
 * Matching is by question text, not by list position. The route re-validates
 * through sanitizeQuestions, which may drop an unusable entry, and the candidate
 * may add or remove a question while the planner runs, so index i on one side is
 * not index i on the other. Repeated question texts pair in order, first with
 * first.
 *
 * Plain .mjs and no imports, same reason as questions.mjs: `web/`'s test runner
 * is `node --test tests/**\/*.test.mjs`.
 */

/**
 * @typedef {Object} AnswerItem
 * @property {string} question
 * @property {string} [answer]
 * @property {number} [maxWords]
 */

/** The answer text of an item, as a definite string. */
const answerOf = (item) => String(item?.answer ?? "");

/** The question text of an item, as a definite string. */
const questionOf = (item) => String(item?.question ?? "");

/**
 * Index a list into first-in-first-out queues keyed by question text.
 *
 * @param {AnswerItem[]} list
 * @returns {Map<string, string[]>} question text → its answers, in list order.
 */
function queueByQuestion(list) {
  /** @type {Map<string, string[]>} */
  const byText = new Map();
  for (const item of list) {
    const key = questionOf(item);
    const queue = byText.get(key);
    if (queue) queue.push(answerOf(item));
    else byText.set(key, [answerOf(item)]);
  }
  return byText;
}

/**
 * Merge a route response into the list as it stands right now.
 *
 * @param {{sent?: AnswerItem[], current?: AnswerItem[], incoming?: AnswerItem[]}} opts
 *   `sent` is the list as posted, `current` the list as the candidate has it now,
 *   `incoming` what the route returned.
 * @returns {AnswerItem[]} `current`, with drafted text folded into the answers
 *   that have not been touched since the request went out.
 */
export function mergeDraftedAnswers({ sent = [], current = [], incoming = [] }) {
  const asSent = queueByQuestion(sent);
  const drafted = queueByQuestion(incoming);

  return current.map((item) => {
    const key = questionOf(item);
    // `?.shift()` on a missing or exhausted queue is undefined, which is exactly
    // the "no counterpart on that side" case.
    const wasSent = asSent.get(key)?.shift();
    const draft = drafted.get(key)?.shift();
    // Added while the request was in flight, or dropped by the route's own
    // validation. Either way there is nothing to merge and the local entry stands.
    if (wasSent === undefined || draft === undefined) return item;
    // Edited since it was sent. The keystrokes are newer than the response.
    if (answerOf(item) !== wasSent) return item;
    return { ...item, answer: draft };
  });
}

/**
 * Whether two lists hold the same questions with the same answers, in order.
 *
 * Compares only what the report stores. `maxWords` is derived from the question
 * text for the word counter and is never written, so a difference in it must not
 * make a saved report look unsaved.
 *
 * @param {AnswerItem[] | null | undefined} a
 * @param {AnswerItem[] | null | undefined} b
 * @returns {boolean} false whenever either side is absent, so "nothing has been
 *   saved yet" and "the screen has moved on" are the same answer to the caller.
 */
export function sameAnswers(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every(
    (item, i) => questionOf(item) === questionOf(b[i]) && answerOf(item) === answerOf(b[i]),
  );
}

/**
 * The saved version an unsaved list was typed over, for its draft. A report with
 * nothing saved has no revision, so there the suggested answers it shows count.
 *
 * @param {string | undefined} revision
 * @param {AnswerItem[]} list The list the page loaded or last saved.
 * @returns {string}
 */
export function answersBase(revision, list) {
  return revision || JSON.stringify(list.map((item) => [questionOf(item), answerOf(item)]));
}

/**
 * Read back a draft of the panel: its questions, the box they are pasted in, and
 * the list it was typed over (`start`).
 *
 * @param {string} content JSON of {questions, paste, start}.
 * @returns {{questions: AnswerItem[], paste: string, start: AnswerItem[]} | null} null when it is not one.
 */
export function answersFromDraft(content) {
  try {
    const { questions, paste, start } = JSON.parse(content);
    const isList = (list) => Array.isArray(list) && list.every((item) => typeof item?.question === "string" && typeof item.answer === "string");
    return isList(questions) && isList(start) && typeof paste === "string" ? { questions, paste, start } : null;
  } catch {
    return null;
  }
}

/**
 * What was typed in a draft and is not in the saved answers, as text to read and
 * copy. Answers it only carried along are left out: they are older than the saved
 * ones. A save or a planner run that finished after the page was left has stored
 * the draft already, and then there is nothing to show.
 *
 * @param {string} content
 * @param {AnswerItem[]} saved
 * @returns {string}
 */
export function unsavedAnswers(content, saved) {
  const draft = answersFromDraft(content);
  if (!draft) return "";
  // The core trims an answer when it writes it.
  const stored = queueByQuestion(saved);
  const before = queueByQuestion(draft.start);
  // With the same question twice and one removed, there is no telling which
  // answer was only carried along, so those are all compared with the saved ones.
  for (const [question, answers] of before) if (answers.length > 1) before.delete(question);
  const missing = draft.questions.filter((item) => {
    const answer = stored.get(questionOf(item))?.shift();
    if (before.get(questionOf(item))?.shift() === answerOf(item)) return false;
    return answer === undefined || (answerOf(item).trim() !== "" && answerOf(item).trim() !== answer.trim());
  });
  return [...missing.map((item) => `${questionOf(item)}\n${answerOf(item)}`.trim()), draft.paste.trim()].filter(Boolean).join("\n\n");
}

/**
 * Whether a save may run, including an explicit removal of the loaded list.
 *
 * A save replaces the stored section with the list on screen, so the saved
 * answers are the base the save is written against. Until they have loaded -
 * the first fetch is in flight or failed - the screen is showing an empty list
 * over a section it knows nothing about, and saving writes that emptiness over
 * real answers. The server has its own refusal for a section it cannot read;
 * this gate is for the section the CLIENT has not read. `busy` is included so
 * the button's disabled state is one answer, not three conditions that can
 * drift apart.
 *
 * @param {{loaded: boolean, busy: unknown, count: number, clear?: boolean, base?: string}} opts
 * @returns {boolean}
 */
export function canSaveAnswers({ loaded, busy, count, clear = false, base }) {
  return loaded === true && busy === null &&
    (count > 0 || (count === 0 && clear === true && typeof base === "string" && base.length > 0));
}

/** Drafting must always have questions; an empty save is never a draft.
 * @param {{loaded: boolean, busy: unknown, count: number}} opts
 */
export function canDraftAnswers({ loaded, busy, count }) {
  return loaded === true && busy === null && count > 0;
}
