import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { answersBase, answersFromDraft, unsavedAnswers } from "../../src/lib/apply/answer-sync.mjs";
import { answersDraftKey, dropLeft, hasDraft, openDraft, readDraft, templateDraftKey, writeDraft } from "../../src/lib/session-draft.mjs";

let store;
beforeEach(() => {
  store = new Map();
  globalThis.sessionStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => void store.set(k, v),
    removeItem: (k) => void store.delete(k),
  };
});

const KEY = templateDraftKey("cv", "mine");
const whole = (saved) => (content) => (content === saved ? "" : content);

test("a draft typed over the saved version goes back into the editor, and stays stored until it is saved", () => {
  writeDraft(KEY, { base: "v1", content: "typed" });
  assert.deepEqual(openDraft(KEY, "v1", whole("saved")), { content: "typed", left: "" });
  assert.deepEqual(readDraft(KEY), { base: "v1", content: "typed" });
});

test("a draft typed over an older version never goes into the editor, and stays readable until thrown away", () => {
  writeDraft(KEY, { base: "v1", content: "typed" });
  const shown = { content: null, left: "typed" };
  assert.deepEqual(openDraft(KEY, "v2", whole("saved later")), shown);
  assert.deepEqual(openDraft(KEY, "v2", whole("saved later")), shown);
  assert.equal(hasDraft(KEY), true);
  // A second one joins it instead of replacing it.
  writeDraft(KEY, { base: "v2", content: "more" });
  assert.deepEqual(openDraft(KEY, "v3", whole("even later")), { content: null, left: "typed\n\nmore" });
  dropLeft(KEY);
  assert.deepEqual(openDraft(KEY, "v3", whole("even later")), { content: null, left: "" });
  assert.equal(hasDraft(KEY), false);
});

test("a draft that a save stored after the page was left shows nothing", () => {
  writeDraft(KEY, { base: "v1", content: "typed" });
  assert.deepEqual(openDraft(KEY, "v2", whole("typed")), { content: null, left: "" });
  assert.equal(store.size, 0);
});

test("moving a long text aside does not need room for it twice", () => {
  const { setItem } = sessionStorage;
  sessionStorage.setItem = (k, v) => {
    const others = [...store].filter(([name]) => name !== k).reduce((n, [, text]) => n + text.length, 0);
    if (others + v.length > 1000) throw new DOMException("full", "QuotaExceededError");
    setItem(k, v);
  };
  const long = "x".repeat(800);
  writeDraft(KEY, { base: "v1", content: long });
  openDraft(KEY, "v2", whole("saved later"));
  assert.equal(openDraft(KEY, "v2", whole("saved later")).left, long);
});

test("each template and each report has a draft of its own", () => {
  const keys = [KEY, templateDraftKey("cover", "mine"), answersDraftKey("007-acme.md"), answersDraftKey("007-other.md")];
  assert.equal(new Set(keys).size, 4);
});

test("unreadable, blocked or full storage is no draft, and no crash", () => {
  store.set(KEY, "{not json");
  assert.equal(readDraft(KEY), null);
  store.set(KEY, '{"base":1,"content":"x"}');
  assert.equal(readDraft(KEY), null);
  const refuse = () => { throw new DOMException("no", "QuotaExceededError"); };
  globalThis.sessionStorage = { getItem: refuse, setItem: refuse, removeItem: refuse };
  writeDraft(KEY, { base: "v1", content: "typed" });
  assert.deepEqual(openDraft(KEY, "v1", whole("saved")), { content: null, left: "" });
});

const packed = (questions, paste = "", start = []) => JSON.stringify({ questions, paste, start });
const WHY = { question: "Why us?", answer: "The product." };

test("an answers draft comes back as it was, and anything else is refused", () => {
  assert.deepEqual(answersFromDraft(packed([{ ...WHY, maxWords: 50 }], "Another?")), { questions: [{ ...WHY, maxWords: 50 }], paste: "Another?", start: [] });
  assert.deepEqual(answersFromDraft(packed([])), { questions: [], paste: "", start: [] });
  for (const bad of ["", "null", "[]", '{"questions":[],"paste":""}', '{"questions":[{"question":"x"}],"paste":"","start":[]}', '{"questions":[null],"paste":"","start":[]}']) assert.equal(answersFromDraft(bad), null, bad);
});

test("the version an answers draft names is the revision, or the suggested list when nothing is saved", () => {
  assert.equal(answersBase("abc", [WHY]), "abc");
  assert.notEqual(answersBase("", [WHY]), answersBase("", [{ ...WHY, answer: "Suggested again." }]));
  assert.equal(answersBase(undefined, [{ ...WHY, maxWords: 5 }]), answersBase("", [WHY]));
});

test("of an answers draft only what the saved answers lack is shown", () => {
  const blank = { question: "What did you build?", answer: "" };
  const filled = { ...blank, answer: "Drafted by the planner." };
  // Stored by a save or a planner run that finished later: all of it is there.
  assert.equal(unsavedAnswers(packed([{ ...WHY, answer: "The product.\n" }, blank]), [WHY, filled]), "");
  assert.equal(unsavedAnswers(packed([{ ...WHY, answer: "Mine." }, blank], "Pasted?"), [WHY, filled]), "Why us?\nMine.\n\nPasted?");
  assert.equal(unsavedAnswers(packed([WHY, blank]), [WHY]), "What did you build?");
  // The same question twice pairs first with first.
  assert.equal(unsavedAnswers(packed([WHY, { ...WHY, answer: "Second." }]), [WHY]), "Why us?\nSecond.");
  // Answers the draft only carried along are older than the saved ones, not unsaved.
  const start = [WHY, { question: "Removed since?", answer: "Old." }];
  assert.equal(unsavedAnswers(packed([...start, blank], "", start), [{ ...WHY, answer: "Saved later." }, filled]), "");
  assert.equal(unsavedAnswers(packed(start, "Pasted?", start), [filled]), "Pasted?");
  // With the same question twice there is no telling which answer was only carried along.
  const twice = [{ ...WHY, answer: "First." }, { ...WHY, answer: "Second." }];
  assert.equal(unsavedAnswers(packed([{ ...WHY, answer: "First." }], "", twice), [{ ...WHY, answer: "Saved later." }]), "Why us?\nFirst.");
});
