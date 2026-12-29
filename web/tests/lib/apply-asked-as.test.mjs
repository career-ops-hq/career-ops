// Which question on the page an answer still belongs to. How this works on a live
// page is in apply-fill-keeps-boxes.test.mjs.
//
// Run from web/: node --test tests/lib/apply-asked-as.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { askedAs, askingElse, sameWords } from "../../src/lib/apply/asked-as.mjs";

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

test("words that an answer changes are still the same question", () => {
  const long = { answer: "Hello" };
  for (const [was, now, about] of [
    ["City *", "City"],
    ["About you 0/500", "About you 5/500", long],
    ["500 characters left", "495 characters left", long],
    ["Town", "Town Please enter a town", { named: true }],
    ["Town Please enter a town", "Town", { named: true }],
    ["1,000 characters left", "995 characters left", long],
    ["About you 0/300 words", "About you 3/300 words", { answer: "Hello to you" }],
    ["Om deg 0/300 ord", "Om deg 3/300 ord", { answer: "Hei til deg" }],
    ["About you 0/500 (500 left)", "About you 5/500 (495 left)", long],
  ]) assert.ok(sameWords(was, now, about), `${was} -> ${now}`);
});

test("other words are another question, and so is any doubt", () => {
  const named = { named: true, answer: "Hello" };
  for (const [was, now, about] of [
    ["City", "Website", named],
    ["Reference 1 name", "Reference 2 name", named],
    ["Pay in 2024", "Pay in 2025", named],
    ["About you 0/500", "Your last job 5/500", named],
    // Without a name of its own, a box can be the next question's.
    ["City", "City of birth", { answer: "Hello" }],
    ["Do you need a visa?", "Do you not need a visa?", named],
    ["Job 1 title", "Job 2 title", { answer: "x y" }],
    ["", "City", named],
    ["City", "", named],
  ]) assert.ok(!sameWords(was, now, about), `${was} -> ${now}`);
});

test("a box asks something else by its words, type, name or site, and one that is gone is not judged", () => {
  const { asked } = askedAs([q("Phone", { name: "phone" }), q("City", { name: "city" })], undefined, "co");
  const now = (...boxes) => [...askingElse(asked, boxes)];
  assert.deepEqual(now(q("Phone", { name: "phone", tag: "co0" }), q("City", { name: "city", tag: "co1" })), []);
  assert.deepEqual(now(q("Phone", { name: "phone", tag: "co0" })), []);
  assert.deepEqual(now(q("City", { name: "city", tag: "co0" }), q("Phone", { name: "phone", tag: "co1" })), ["co0", "co1"]);
  for (const other of [{ type: "date" }, { name: "mobile" }, { site: "https://other.example.test" }]) {
    assert.deepEqual(now(q("Phone", { name: "phone", tag: "co0", ...other })), ["co0"], JSON.stringify(other));
  }
  assert.deepEqual(now(q("Phone number", { name: "phone", tag: "co0" })), []);
});

test("a name that several boxes share does not tell them apart", () => {
  const { asked } = askedAs([q("Phone", { name: "answers[]" }), q("Phone number", { name: "answers[]" })], undefined, "co");
  const swapped = [q("Phone number", { name: "answers[]", tag: "co0" }), q("Phone", { name: "answers[]", tag: "co1" })];
  assert.deepEqual([...askingElse(asked, swapped)], ["co0", "co1"]);
});

test("words that could be the same are another question when they moved, or when another box clearly changed", () => {
  // The names belong to the places here: the first answer, the second one.
  const form = (...labels) => labels.map((label, i) => q(label, { name: `answers[${i}]`, tag: `co${i}` }));
  const changed = (was, now, answers) => [...askingElse(askedAs(form(...was), undefined, "co").asked, form(...now), answers)];
  assert.deepEqual(changed(["Email", "City", "City of birth"], ["Email", "City of birth", "City"]), ["co1", "co2"]);
  assert.deepEqual(changed(["City", "Email"], ["City of birth", "City"]), ["co0", "co1"]);
  assert.deepEqual(changed(["Years in job 1", "Years in job 2"], ["Years in job 2", "Years in job 1"], { co0: "7", co1: "3" }), ["co0", "co1"]);
  assert.deepEqual(changed(["City", "Phone"], ["City of birth", "Languages"]), ["co0", "co1"]);
  assert.deepEqual(changed(["City", "Phone"], ["City This field is required", "Phone"]), []);
  // Two questions with the same words, and one of them gets an error text.
  assert.deepEqual(changed(["Title", "Title"], ["Title This field is required", "Title"]), []);
});

test("a title that the reader loses to a follow-up question in the same block is not another question", () => {
  const { asked } = askedAs([q("Do you need a visa?", { type: "select", name: "visa" })], undefined, "co");
  for (const label of ["", "visa"]) assert.deepEqual([...askingElse(asked, [q(label, { type: "select", name: "visa", tag: "co0" }), q("Which visa?", { name: "which" })])], []);
  // Two controls without words are no sign that one took the other's place.
  const { asked: two } = askedAs([q("Do you need a visa?", { type: "radio", name: "visa" }), q("", { name: "" })], undefined, "co");
  assert.deepEqual([...askingElse(two, [q("", { type: "radio", name: "visa", tag: "co0" }), q("", { name: "", tag: "co1" })])], []);
});

test("what a search list shows inside its label does not make it another question by itself", () => {
  const list = (label, tag = "") => ({ ...q(label, { type: "select", tag }), listInLabel: true });
  const { asked } = askedAs([list("Country Select..."), q("City")], undefined, "co");
  assert.deepEqual([...askingElse(asked, [list("Country Norway", "co0"), q("City", { tag: "co1" })])], []);
  assert.deepEqual([...askingElse(asked, [list("City Norway", "co0"), q("Country", { tag: "co1" })])], ["co0", "co1"]);
  const { asked: short } = askedAs([list("国家Select..."), list("性别Select...")], undefined, "co");
  assert.deepEqual([...askingElse(short, [list("国家挪威", "co0"), list("性别Select...", "co1")])], []);
  // Two lists swap once something was picked, or go on to other questions.
  const lists = (...labels) => labels.map((label, i) => list(label, `co${i}`));
  const { asked: two } = askedAs(["Country of residence Select...", "Country of birth Select..."].map((label) => list(label)), undefined, "co");
  assert.deepEqual([...askingElse(two, lists("Country of residence Norway", "Country of birth Sweden"))], []);
  assert.deepEqual([...askingElse(two, lists("Country of birth Norway", "Country of residence Sweden"))], ["co0", "co1"]);
  assert.deepEqual([...askingElse(two, lists("Nationality Norway", "Language Sweden"))], ["co0", "co1"]);
});

test("an upload still asks its question once it shows the file a fill put there", () => {
  const { asked } = askedAs([q("Resume", { type: "file" })], undefined, "co");
  const now = (label) => [q(label, { type: "file", tag: "co0" })];
  const filled = asked.map((a) => ({ ...a, file: "jane-doe.pdf" }));
  assert.deepEqual([...askingElse(filled, now("jane-doe.pdf 120 KB"))], []);
  assert.deepEqual([...askingElse(filled, now("Replace resume"))], []);
  assert.deepEqual([...askingElse(asked, now("jane-doe.pdf 120 KB"))], ["co0"]);
  assert.deepEqual([...askingElse(filled, now("Cover letter"))], ["co0"]);
});
