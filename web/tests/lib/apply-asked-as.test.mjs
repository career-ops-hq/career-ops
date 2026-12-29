// Which question on the page an answer still belongs to. How this works on a live
// page is in apply-fill-keeps-boxes.test.mjs.
//
// Run from web/: node --test tests/lib/apply-asked-as.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { askedAs } from "../../src/lib/apply/asked-as.mjs";

const q = (label, more = {}) => ({ type: "text", label, name: "", tag: "", site: "https://jobs.example.test", ...more });
/** Reads `first`, then `next`, and says which question of `first` each one of `next` is (-1: a new one). */
const again = (first, next, change = (asked) => asked) => {
  const read = askedAs(first, undefined, "co");
  return askedAs(next, change(read.asked), "co").ids.map((id) => read.ids.indexOf(id));
};

test("a first read numbers its questions by place", () => {
  assert.deepEqual(askedAs([q("Name"), q("City")], undefined, "co").ids, ["co0", "co1"]);
});

test("a question keeps its id wherever it moves, and a new one gets an id never given out", () => {
  assert.deepEqual(again([q("Name"), q("City")], [q("Boss"), q("City"), q("Name")]), [-1, 1, 0]);
});

test("a question that differs in any way is a new one, also in the same box", () => {
  for (const other of [{ label: "Team lead" }, { name: "lead" }, { type: "date" }, { site: "https://other.example.test" }]) {
    assert.deepEqual(again([q("Team")], [q("Team", other)]), [-1], JSON.stringify(other));
    assert.deepEqual(again([q("Team")], [q("Team", { tag: "co0", ...other })]), [-1], JSON.stringify(other));
  }
});

test("a question that was lost stays lost when its words come back", () => {
  const first = askedAs([q("Team")], undefined, "co");
  const second = askedAs([q("Team lead", { tag: "co0" })], first.asked, "co");
  assert.notEqual(askedAs([q("Team")], second.asked, "co").ids[0], "co0");
});

test("two questions with the same words are told apart by their box, and not at all without it", () => {
  const twice = [q("Employer"), q("Employer")];
  assert.deepEqual(again(twice, [q("Employer", { tag: "co1" })]), [1]);
  assert.deepEqual(again(twice, [q("Employer", { tag: "co0" })]), [0]);
  assert.deepEqual(again(twice, [q("Employer", { tag: "co0" }), q("Employer")]), [0, 1]);
  assert.deepEqual(again(twice, [q("Employer")]), [-1]);
  assert.deepEqual(again(twice, twice), [-1, -1]);
  // A page that copies a box copies its tag too.
  assert.deepEqual(again([q("Employer")], [q("Employer", { tag: "co0" }), q("Employer", { tag: "co0" })]), [-1, -1]);
});

test("an upload keeps its id under a new label only when that shows the file a fill put there", () => {
  const upload = (label, tag = "co0") => [q(label, { type: "file", tag })];
  const filled = (asked) => asked.map((a) => ({ ...a, file: "jane-doe.pdf" }));
  assert.deepEqual(again(upload("Resume", ""), upload("jane-doe.pdf 120 KB"), filled), [0]);
  assert.deepEqual(again(upload("Resume", ""), upload("jane-doe.pdf 120 KB")), [-1]);
  assert.deepEqual(again(upload("Resume", ""), [{ ...upload("jane-doe.pdf 120 KB")[0], name: "cover" }], filled), [-1]);
  assert.deepEqual(again(upload("Resume", ""), upload("Cover letter (e.g. cover-letter.pdf)"), filled), [-1]);
});
