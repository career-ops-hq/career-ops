// The reader and the Skip/Undo writers must agree on a row's URL when its note
// uses ` — `, ` -- ` or both (#9162): split at the earliest eligible
// separator, and read an ASCII `--` note on a bare URL cell whether the row is
// open or checked.
//
// Run:  node --test tests/lib/inbox-note-separators.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseInbox } from "../../src/lib/pipeline-table.mjs";
import { applyInboxSkip } from "../../src/lib/core/inbox-skip.mjs";

const URL = "https://p.co/job";

test("a blocked row with mixed `--` and `—` notes splits at the earliest separator", () => {
  const [row] = parseInbox("- [!] https://example.com/a -- Error: login required — paste text\n");
  assert.equal(row.url, "https://example.com/a");
  assert.equal(row.needsUser, true);
  assert.equal(row.note, "Error: login required — paste text");
});

test("an open bare URL row splits its ASCII `--` note the same way as a checked one", () => {
  for (const box of ["[ ]", "[x]"]) {
    const [row] = parseInbox(`- ${box} ${URL} -- unreadable: timeout\n`);
    assert.equal(row.url, URL, box);
    assert.equal(row.note, "unreadable: timeout", box);
  }
});

test("Skip and Undo split a blocked row's mixed separators at the earliest one", () => {
  const row = `- [!] ${URL} -- Error: login required — paste text`;
  const text = ["## Pending", "", row, ""].join("\n");
  const skipped = applyInboxSkip(text, URL, true);
  assert.equal(skipped.ok, true);
  assert.equal(skipped.matched, 1);
  assert.equal(skipped.text, text.replace("- [!]", "- [X]"));
  const undone = applyInboxSkip(skipped.text, URL, false);
  assert.equal(undone.ok, true);
  assert.equal(undone.text, text);
});

test("Skip and Undo match a bare open URL row with an ASCII `--` note the same way", () => {
  const row = `- [ ] ${URL} -- unreadable: timeout`;
  const text = ["## Pending", "", row, ""].join("\n");
  const skipped = applyInboxSkip(text, URL, true);
  assert.equal(skipped.ok, true);
  assert.equal(skipped.matched, 1);
  assert.equal(skipped.text, text.replace("- [ ]", "- [x]"));
  const undone = applyInboxSkip(skipped.text, URL, false);
  assert.equal(undone.ok, true);
  assert.equal(undone.text, text);
});

test("an ASCII `--` inside an open row's location stays in that field", () => {
  const row = `- [ ] ${URL} | Acme | Engineer | Remote -- US only`;
  const text = ["## Pending", "", row, ""].join("\n");
  const skipped = applyInboxSkip(text, URL, true);
  assert.equal(skipped.ok, true);
  assert.equal(skipped.text, text.replace("- [ ]", "- [x]"));
  const undone = applyInboxSkip(skipped.text, URL, false);
  assert.equal(undone.ok, true);
  assert.equal(undone.text, text);
});
