import test from "node:test";
import assert from "node:assert/strict";
import { cvSaveUsesKeepalive, draftChange, draftFromStore, draftToStore, editorReducer, editorStatus, followUpJob, initialEditor, saveFollowUp, shouldSave } from "../../src/lib/cv-editor-state.mjs";

const ready = (content, extra = {}) => ({
  ...initialEditor(),
  phase: "ready",
  content,
  saved: extra.saved ?? content,
  exists: true,
  ...extra,
});

test("a new edit is unsaved, and a finished save of that same text is saved", () => {
  let state = editorReducer(ready("Jane Doe\n"), { type: "edit", content: "Jane Doe\n\nTuesday review." });
  assert.equal(editorStatus(state).label, "Unsaved");
  assert.equal(editorStatus(state).canSave, true);
  state = editorReducer(state, { type: "save-start", content: state.content });
  assert.equal(editorStatus(state).label, "Saving");
  state = editorReducer(state, { type: "save-ok", content: "Jane Doe\n\nTuesday review." });
  assert.equal(editorStatus(state).label, "Saved");
  assert.equal(shouldSave(state), false);
  assert.equal(draftToStore(state), null);
});

test("a save that finishes after a newer edit does not call the newer edit saved", () => {
  let state = editorReducer(ready("one"), { type: "edit", content: "one two" });
  state = editorReducer(state, { type: "save-start", content: "one two" });
  state = editorReducer(state, { type: "edit", content: "one two three" });
  assert.equal(editorStatus(state).label, "Unsaved");
  state = editorReducer(state, { type: "save-ok", content: "one two" });
  assert.equal(state.saved, "one two");
  assert.equal(state.content, "one two three");
  assert.equal(editorStatus(state).label, "Unsaved");
  assert.equal(shouldSave(state), true);
  assert.deepEqual(draftToStore(state), { base: "one two", content: "one two three" });
});

test("a failed save stays unsaved and names the error", () => {
  let state = editorReducer(ready("one"), { type: "edit", content: "one two" });
  state = editorReducer(state, { type: "save-start", content: "one two" });
  state = editorReducer(state, { type: "save-failed", content: "one two", error: "write failed" });
  assert.equal(editorStatus(state).label, "Unsaved");
  assert.equal(editorStatus(state).canSave, true);
  assert.equal(state.error, "write failed");
  assert.equal(state.inflight, null);
});

test("an edit made while a save is in flight still autosaves after that save fails", () => {
  let state = editorReducer(ready("one"), { type: "edit", content: "one two" });
  state = editorReducer(state, { type: "save-start", content: "one two" });
  state = editorReducer(state, { type: "edit", content: "one two three" });
  state = editorReducer(state, { type: "save-failed", content: "one two", error: "write failed" });
  assert.equal(state.content, "one two three");
  assert.equal(state.error, null);
  assert.equal(state.inflight, null);
  assert.equal(shouldSave(state), true);
  assert.equal(editorStatus(state).label, "Unsaved");
});

test("a failed save does not autosave again until the next edit", () => {
  let state = editorReducer(ready("one"), { type: "edit", content: "one two" });
  state = editorReducer(state, { type: "save-start", content: "one two" });
  state = editorReducer(state, { type: "save-failed", content: "one two", error: "write failed" });
  assert.equal(shouldSave(state), false);
  state = editorReducer(state, { type: "edit", content: "one two three" });
  assert.equal(shouldSave(state), true);
});

test("a failed load leaves the stored draft alone, and a saved CV clears it", () => {
  assert.equal(draftChange(initialEditor()), undefined);
  assert.equal(draftChange(editorReducer(initialEditor(), { type: "load-failed", error: "The CV could not be loaded." })), undefined);
  assert.equal(draftChange(ready("one")), null);
  assert.deepEqual(draftChange(ready("one two", { saved: "one" })), { base: "one", content: "one two" });
});

test("a draft written on top of the file comes back, and a draft for an older file does not", () => {
  const restored = editorReducer(initialEditor(), {
    type: "loaded",
    content: "on disk",
    exists: true,
    draft: { base: "on disk", content: "on disk plus a line" },
  });
  assert.equal(restored.content, "on disk plus a line");
  assert.equal(editorStatus(restored).label, "Unsaved");

  const stale = editorReducer(initialEditor(), {
    type: "loaded",
    content: "replaced on disk",
    exists: true,
    draft: { base: "on disk", content: "on disk plus a line" },
  });
  assert.equal(stale.content, "replaced on disk");
  assert.equal(editorStatus(stale).label, "Saved");
});

test("an empty editor does not say Saved when cv.md does not exist", () => {
  const state = editorReducer(initialEditor(), { type: "loaded", content: "", exists: false, draft: null });
  assert.equal(state.exists, false);
  assert.equal(editorStatus(state).label, "No file yet");
  assert.equal(editorStatus(state).canSave, false);
});

test("reverting to the saved text while another save is in flight still says Saving", () => {
  let state = editorReducer(ready("A"), { type: "edit", content: "B" });
  state = editorReducer(state, { type: "save-start", content: "B" });
  state = editorReducer(state, { type: "edit", content: "A" });
  assert.equal(state.inflight, "B");
  assert.equal(editorStatus(state).label, "Saving");
  assert.deepEqual(draftToStore(state), { base: "A", inflight: "B", content: "A" });
  const landed = editorReducer(initialEditor(), {
    type: "loaded",
    content: "B",
    exists: true,
    draft: draftToStore(state),
  });
  assert.equal(landed.content, "A");
  const replaced = editorReducer(initialEditor(), {
    type: "loaded",
    content: "replaced on disk",
    exists: true,
    draft: draftToStore(state),
  });
  assert.equal(replaced.content, "replaced on disk");
});

test("a stored draft keeps the in-flight base for the reload", () => {
  let state = editorReducer(ready("A"), { type: "edit", content: "B" });
  state = editorReducer(state, { type: "save-start", content: "B" });
  state = editorReducer(state, { type: "edit", content: "C" });
  const draft = draftFromStore(JSON.parse(JSON.stringify(draftToStore(state))));
  assert.equal(draft.inflight, "B");
  const landed = editorReducer(initialEditor(), { type: "loaded", content: "B", exists: true, draft });
  assert.equal(landed.content, "C");
  const ignored = draftFromStore({ base: "A", content: "C", inflight: { nope: true } });
  assert.equal(ignored.inflight, undefined);
});

test("a conflicting save keeps the draft and does not write again", () => {
  let state = editorReducer(ready("A"), { type: "edit", content: "C" });
  state = editorReducer(state, { type: "save-start", content: "C" });
  state = editorReducer(state, { type: "edit", content: "D" });
  state = editorReducer(state, {
    type: "save-failed",
    content: "C",
    error: "cv.md changed somewhere else. Your text is still in this tab.",
    conflict: true,
  });
  assert.equal(state.content, "D");
  assert.equal(state.saved, "A");
  assert.equal(shouldSave(state), false);
  assert.equal(editorStatus(state).canSave, false);
  state = editorReducer(state, { type: "edit", content: "E" });
  assert.equal(state.content, "E");
  assert.equal(shouldSave(state), false);
  assert.equal(draftToStore(state).content, "E");
});

test("reverting to the saved text during a conflict does not look saved", () => {
  let state = editorReducer(ready("A"), { type: "edit", content: "B" });
  state = editorReducer(state, { type: "save-start", content: "B" });
  state = editorReducer(state, { type: "edit", content: "A" });
  state = editorReducer(state, {
    type: "save-failed",
    content: "B",
    error: "cv.md changed somewhere else. Your text is still in this tab.",
    conflict: true,
  });
  assert.equal(state.content, "A");
  assert.equal(state.saved, "A");
  assert.equal(editorStatus(state).label, "Unsaved");
  assert.equal(editorStatus(state).canSave, false);
  assert.equal(shouldSave(state), false);
  assert.deepEqual(draftToStore(state), { base: "A", content: "A" });
  const loaded = editorReducer(initialEditor(), {
    type: "loaded",
    content: "Written elsewhere.",
    exists: true,
    draft: draftToStore(state),
  });
  assert.equal(loaded.content, "Written elsewhere.");
  assert.equal(draftToStore(loaded), null);
});

test("keepalive measures the whole body, escaping included", () => {
  const hash = "0".repeat(64);
  const payload = { content: "\n".repeat(35_000), backup: false, expected: { hash, exists: true } };
  assert.equal(cvSaveUsesKeepalive(true, payload), false);
  assert.equal(cvSaveUsesKeepalive(true, { content: "Jane Doe\n", backup: true, expected: { hash: "", exists: false } }), true);
  assert.equal(cvSaveUsesKeepalive(false, payload), false);
});

test("an exit flush keeps keepalive when an ordinary save finishes first", () => {
  const job = followUpJob({ keepalive: false }, { text: "C", keepalive: true }, "C");
  assert.deepEqual(job, { text: "C", keepalive: true });
  assert.deepEqual(followUpJob({ keepalive: false }, null, "C"), { text: "C", keepalive: false });
});

test("a follow-up save expects the write that just landed", () => {
  let state = editorReducer(ready("A"), { type: "edit", content: "B" });
  state = editorReducer(state, { type: "save-start", content: "B" });
  assert.equal(saveFollowUp(state, "B", "hash-of-B"), null);
  state = editorReducer(state, { type: "edit", content: "C" });
  assert.deepEqual(saveFollowUp(state, "B", "hash-of-B"), { text: "C", expected: { content: "B", exists: true, hash: "hash-of-B" } });
  assert.equal(saveFollowUp(state, "A", "hash-of-A"), null);
});

test("the hash a save names follows the load, each save and an import", () => {
  let state = editorReducer(initialEditor(), { type: "loaded", content: "A", exists: true, hash: "hash-of-A", draft: null });
  assert.equal(state.savedHash, "hash-of-A");
  state = editorReducer(state, { type: "edit", content: "B" });
  state = editorReducer(state, { type: "save-start", content: "B" });
  state = editorReducer(state, { type: "save-ok", content: "B", hash: "hash-of-B" });
  assert.equal(state.savedHash, "hash-of-B");
  state = editorReducer(state, { type: "save-ok", content: "late", hash: "hash-of-late" });
  assert.equal(state.savedHash, "hash-of-B", "a save result for text not in flight changes nothing");
  state = editorReducer(state, { type: "imported", content: "# Imported\n", hash: "hash-of-import" });
  assert.equal(state.savedHash, "hash-of-import");
});

test("a newer edit keeps the in-flight text as a draft base", () => {
  let state = editorReducer(ready("A"), { type: "edit", content: "B" });
  state = editorReducer(state, { type: "save-start", content: "B" });
  state = editorReducer(state, { type: "edit", content: "C" });
  assert.deepEqual(draftToStore(state), { base: "A", inflight: "B", content: "C" });
  const landed = editorReducer(initialEditor(), {
    type: "loaded",
    content: "B",
    exists: true,
    draft: draftToStore(state),
  });
  assert.equal(landed.content, "C");
});

test("an imported CV replaces the box, and a late save result does not bring the old draft back", () => {
  let state = editorReducer(ready("Jane Doe\n"), { type: "edit", content: "Jane Doe\n\nTuesday review." });
  state = editorReducer(state, { type: "save-start", content: state.content });
  state = editorReducer(state, { type: "imported", content: "# Imported\n" });
  assert.equal(state.content, "# Imported\n");
  assert.equal(state.saved, "# Imported\n");
  assert.equal(state.inflight, null);
  assert.equal(state.conflict, false);
  assert.equal(editorStatus(state).label, "Saved");
  assert.equal(draftToStore(state), null);
  const lateFail = editorReducer(state, {
    type: "save-failed",
    content: "Jane Doe\n\nTuesday review.",
    error: "write failed",
    conflict: true,
  });
  assert.equal(lateFail.content, "# Imported\n");
  assert.equal(lateFail.conflict, false);
  const lateOk = editorReducer(state, { type: "save-ok", content: "Jane Doe\n\nTuesday review." });
  assert.equal(lateOk.saved, "# Imported\n");
  assert.equal(editorReducer(initialEditor(), { type: "imported", content: "# Imported\n" }).phase, "loading");
});

test("a failed load cannot be saved, so an empty page cannot replace the file", () => {
  const state = editorReducer(initialEditor(), { type: "load-failed", error: "The CV could not be loaded." });
  assert.equal(editorStatus(state).canSave, false);
  assert.equal(shouldSave(state), false);
  assert.equal(state.content, "");
});

test("the prior CV is backed up once per load, not again after each autosave", () => {
  const save = (state, content) => {
    let next = editorReducer(state, { type: "edit", content });
    const backup = next.snapshotPrior;
    next = editorReducer(next, { type: "save-start", content });
    return { backup, state: editorReducer(next, { type: "save-ok", content, hash: `hash-of-${content}` }) };
  };
  const loaded = { type: "loaded", content: "A", exists: true, hash: "hash-of-A", draft: null };
  let step = save(editorReducer(initialEditor(), loaded), "B");
  assert.equal(step.backup, true, "the first save keeps the CV as it was loaded");
  step = save(step.state, "C");
  assert.equal(step.backup, false, "an edit after an autosave asks for no second backup");
  step = save(step.state, "D");
  assert.equal(step.backup, false);

  // An import replaces the whole CV, so the text it brought in is kept once too.
  step = save(editorReducer(step.state, { type: "imported", content: "Imported", hash: "hash-of-Imported" }), "E");
  assert.equal(step.backup, true);
  assert.equal(save(step.state, "F").backup, false);
});

test("a failed first save still owes the backup", () => {
  let state = editorReducer(ready("A"), { type: "edit", content: "B" });
  state = editorReducer(state, { type: "save-start", content: "B" });
  state = editorReducer(state, { type: "save-failed", content: "B", error: "write failed" });
  state = editorReducer(state, { type: "edit", content: "C" });
  assert.equal(state.snapshotPrior, true);
});
