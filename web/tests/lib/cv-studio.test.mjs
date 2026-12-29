// The CV Studio edits a tailored CV's HTML in place: these tests drive the
// parser, the edit model, and the renderer the way the page and the API do.

import test from "node:test";
import assert from "node:assert/strict";
import { parseBlocks, renderBlocks, htmlText } from "../../src/lib/cv-studio/html-blocks.mjs";
import { parseBaseCv } from "../../src/lib/cv-studio/base-cv.mjs";
import * as cvMarkdown from "../../../lib/cv-markdown.mjs";
import {
  alignBullets,
  buildStudioDoc,
  emptyEdits,
  parseEdits,
  applyRecordedEdit,
  isStudioUndoKey,
  pushUndo,
  resolveStudio,
  restoredId,
  studioReducer,
  UNDO_LIMIT,
  wordDiff,
} from "../../src/lib/cv-studio/studio.mjs";

const HTML = `<html><head><style>.page{}</style></head><body><div class="page">
  <div class="header"><h1>Jordan Rivera</h1></div>
  <div class="section">
    <div class="section-title">Professional Summary</div>
    <div class="summary-text">Applied AI engineer shipping MLOps systems.</div>
  </div>
  <div class="section">
    <div class="section-title">Core Competencies</div>
    <div class="competencies-grid">
      <span class="competency-tag">MLOps</span>
      <span class="competency-tag">Kubernetes</span>
    </div>
  </div>
  <div class="section">
    <div class="section-title">Work Experience</div>
    <div class="job">
  <div class="job-header"><span class="job-company">TechFin Corp</span><span class="job-period">2020-2024</span></div>
  <ul>
    <li>Led MLOps platform team (3 engineers): model registry, feature store</li>
    <li>Designed fraud pipeline on Kafka &amp; Flink</li>
    <li>Mentored new engineers in Python</li>
  </ul>
</div>
    <div class="job">
  <div class="job-header"><span class="job-company">DataStartup Inc</span><span class="job-period">2018-2020</span></div>
  <ul>
    <li>Built NLP pipeline</li>
  </ul>
</div>
  </div>
</div></body></html>`;

const CV_MD = `# Jordan Rivera

## Professional Summary

Full-stack AI engineer building production ML systems.

## Work Experience

### TechFin Corp -- Austin, TX

- Led ML platform team (3 engineers), built model registry and feature store
- Designed fraud pipeline on Kafka & Flink
- Ran the on-call rotation for the model serving stack

### DataStartup Inc -- Remote

- Built NLP pipeline
`;

// Mirrors build-cv-html.mjs's sunil-pack markup for a grouped company: the
// shared heading (Xalts) is a standalone row between two <div class="job">
// entries, not inside either one, and each grouped role's own job-company
// span is left empty. PlanMyRounds and Kiki render their company name as a
// link, the way companyUrl always does.
const GROUPED_HTML = `<html><head><style>.page{}</style></head><body><div class="page">
  <div class="section">
    <div class="section-title">Work Experience</div>
    <div class="job">
<div class="two-col"><div class="left designation">Founder</div><div class="right">2025 - Present</div></div>
<div class="two-col"><div class="left company"><span class="job-company"><a href="https://planmyrounds.example/">PlanMyRounds</a></span></div></div>
<ul><li>Founder bullet.</li></ul>
</div>
    <div class="job">
<div class="two-col"><div class="left designation">Co-founder</div><div class="right">2024 - 2025</div></div>
<div class="two-col"><div class="left company"><span class="job-company"><a href="https://kiki.example/">Kiki</a></span></div></div>
<ul><li>Kiki bullet.</li></ul>
</div>
  <div class="two-col"><div class="left company"><span class="job-company">Xalts</span></div><div class="right">2022 - 2024</div></div>
  <div class="job">
<div class="two-col"><div class="left designation">Product Lead</div><div class="right">2023 - 2024</div></div>
<div class="two-col"><div class="left company"><span class="job-company"></span></div></div>
<ul><li>Role one bullet.</li></ul>
</div>
  <div class="job">
<div class="two-col"><div class="left designation">Design Lead</div><div class="right">2022 - 2023</div></div>
<div class="two-col"><div class="left company"><span class="job-company"></span></div></div>
<ul><li>Role two bullet.</li></ul>
</div>
  </div>
</div></body></html>`;

const KEYWORDS = ["MLOps", "Kubernetes", "Python", "Kafka", "on-call"];
const keywordsIn = (text) => KEYWORDS.filter((k) => text.toLowerCase().includes(k.toLowerCase()));

function studio() {
  const tree = parseBlocks(HTML);
  const base = parseBaseCv(CV_MD, cvMarkdown);
  const items = new Map(tree.sections.flatMap((s) => s.items.map((i) => [i.id, i])));
  const itemText = (id) => (items.get(id).kind === "tag" ? items.get(id).label : "");
  const doc = buildStudioDoc({ tree, base, keywords: KEYWORDS, sourceHash: "h1", keywordsIn, itemText, fixedText: "Jordan Rivera" });
  return { tree, doc };
}

const visibleBullets = (html) => parseBlocks(html).sections.flatMap((s) => s.items.flatMap((i) => i.bullets.map((b) => b.text)));

test("parseBlocks reads sections, entries, and bullets with stable ids", () => {
  const { sections } = parseBlocks(HTML);
  assert.deepEqual(
    sections.map((s) => [s.id, s.kind, s.items.map((i) => `${i.id}:${i.label}:${i.bullets.length}`)]),
    [
      ["s0", "summary", ["s0i0:Professional Summary:1"]],
      ["s1", "competencies", ["s1i0:MLOps:0", "s1i1:Kubernetes:0"]],
      ["s2", "experience", ["s2i0:TechFin Corp:3", "s2i1:DataStartup Inc:1"]],
    ],
  );
  assert.equal(sections[2].items[0].bullets[1].text, "Designed fraud pipeline on Kafka & Flink");
});

test("rendering with no edits returns the tailored HTML byte for byte", () => {
  const tree = parseBlocks(HTML);
  assert.equal(renderBlocks(tree, { hidden: new Set(), order: {}, text: {} }), HTML);
});

test("parseBaseCv reads the summary and each entry's bullets from cv.md", () => {
  assert.deepEqual(parseBaseCv(CV_MD, cvMarkdown), {
    summary: "Full-stack AI engineer building production ML systems.",
    entries: [
      { company: "TechFin Corp", bullets: ["Led ML platform team (3 engineers), built model registry and feature store", "Designed fraud pipeline on Kafka & Flink", "Ran the on-call rotation for the model serving stack"] },
      { company: "DataStartup Inc", bullets: ["Built NLP pipeline"] },
    ],
  });
});

test("parseBaseCv joins soft-wrapped bullet continuations", () => {
  // Pandoc wraps cv.md at 72 columns: the end of a longer bullet, often the
  // metric, sits on the next line and used to be dropped (#9111).
  const md = `## Work Experience

### TechFin Corp -- Austin, TX

-   Designed real-time fraud detection pipeline: 99.7% precision at 50ms
    p99
- Led **the platform
  team** across three regions, cutting deploy time
  from hours to minutes
- Built a real-
  time scoring service
- Cut cost -
  benefit review time in half
`;
  assert.deepEqual(parseBaseCv(md, cvMarkdown).entries, [
    {
      company: "TechFin Corp",
      bullets: [
        "Designed real-time fraud detection pipeline: 99.7% precision at 50ms p99",
        "Led the platform team across three regions, cutting deploy time from hours to minutes",
        "Built a real-time scoring service",
        "Cut cost - benefit review time in half",
      ],
    },
  ]);
});

test("parseBaseCv stops a bullet at blank lines and block boundaries", () => {
  const md = `## Work Experience

### TechFin Corp -- Austin, TX

- First bullet

  A paragraph after a blank line is not part of it.
- Second bullet
1. A numbered item is not a continuation.
- Third bullet
  - Nested bullet
    with its own wrap
- Fourth bullet
| Metric | Value |
- Fifth bullet
---
- Sixth bullet
\`\`\`
code, not a continuation
\`\`\`
- Seventh bullet
<!-- a comment, not a continuation -->
- Eighth bullet
**Senior Engineer**
- Ninth bullet
#### A subheading
- Tenth bullet
`;
  assert.deepEqual(parseBaseCv(md, cvMarkdown).entries[0].bullets, [
    "First bullet",
    "Second bullet",
    "Third bullet",
    "Nested bullet with its own wrap",
    "Fourth bullet",
    "Fifth bullet",
    "Sixth bullet",
    "Seventh bullet",
    "Eighth bullet",
    "Ninth bullet",
    "Tenth bullet",
  ]);
});

test("parseBaseCv reads wrapped bullets from a CRLF cv.md with later sections", () => {
  const md = [
    "## Professional Summary",
    "",
    "Engineer building production ML systems.",
    "",
    "## Work Experience",
    "",
    "### TechFin Corp -- Austin, TX",
    "",
    "- Designed fraud pipeline on Kafka and Flink, holding 99.7% precision",
    "  at 50ms p99",
    "",
    "### DataStartup Inc -- Remote",
    "",
    "- Built NLP pipeline for support tickets, deflecting a third of",
    "  routine questions",
    "",
    "## Skills",
    "",
    "- Python, wrapped onto",
    "  a second line that is not experience",
    "",
  ].join("\r\n");
  const base = parseBaseCv(md, cvMarkdown);
  assert.equal(base.summary, "Engineer building production ML systems.");
  assert.deepEqual(base.entries, [
    { company: "TechFin Corp", bullets: ["Designed fraud pipeline on Kafka and Flink, holding 99.7% precision at 50ms p99"] },
    { company: "DataStartup Inc", bullets: ["Built NLP pipeline for support tickets, deflecting a third of routine questions"] },
  ]);
});

test("a wrapped bullet the tailor dropped is restorable in full", () => {
  const md = CV_MD.replace(
    "- Ran the on-call rotation for the model serving stack",
    "- Ran the on-call rotation for the model serving stack across\n  three regions",
  );
  const tree = parseBlocks(HTML);
  const base = parseBaseCv(md, cvMarkdown);
  const items = new Map(tree.sections.flatMap((s) => s.items.map((i) => [i.id, i])));
  const itemText = (id) => (items.get(id).kind === "tag" ? items.get(id).label : "");
  const doc = buildStudioDoc({ tree, base, keywords: KEYWORDS, sourceHash: "h1", keywordsIn, itemText, fixedText: "Jordan Rivera" });
  assert.deepEqual(doc.sections[2].items[0].restorable, [
    { text: "Ran the on-call rotation for the model serving stack across three regions", keywords: ["on-call"] },
  ]);
});

test("alignBullets pairs rewrites with their originals and leaves the rest unused", () => {
  const result = alignBullets(["Designed fraud pipeline on Kafka", "Something entirely new"], ["Built NLP pipeline", "Designed fraud pipeline on Kafka & Flink"]);
  assert.deepEqual(result.pairs, [1, null]);
  assert.deepEqual(result.unused, [0]);
});

test("each bullet knows its original, its change, and the keywords that drove it", () => {
  const { doc } = studio();
  const techfin = doc.sections[2].items[0];
  assert.deepEqual(
    techfin.bullets.map((b) => [b.change, b.base, b.drivenBy]),
    [
      ["edited", "Led ML platform team (3 engineers), built model registry and feature store", ["MLOps"]],
      ["same", "Designed fraud pipeline on Kafka & Flink", []],
      ["new", null, ["Python"]],
    ],
  );
  assert.deepEqual(techfin.restorable, [{ text: "Ran the on-call rotation for the model serving stack", keywords: ["on-call"] }]);
  assert.equal(doc.sections[0].items[0].bullets[0].base, "Full-stack AI engineer building production ML systems.");
});

test("cmd or ctrl plus z undoes, including caps lock, and shift stays redo", () => {
  assert.equal(isStudioUndoKey({ key: "z", metaKey: true }), true);
  assert.equal(isStudioUndoKey({ key: "z", ctrlKey: true }), true);
  assert.equal(isStudioUndoKey({ key: "Z", metaKey: true, shiftKey: false }), true);
  assert.equal(isStudioUndoKey({ key: "Z", ctrlKey: true, shiftKey: false }), true);
  assert.equal(isStudioUndoKey({ key: "z", metaKey: true, shiftKey: true }), false);
  assert.equal(isStudioUndoKey({ key: "Z", ctrlKey: true, shiftKey: true }), false);
  assert.equal(isStudioUndoKey({ key: "z" }), false);
  assert.equal(isStudioUndoKey({ key: "y", metaKey: true }), false);
  assert.equal(isStudioUndoKey(null), false);
});

test("the undo history keeps the last 30 states in order and drops the oldest", () => {
  const states = Array.from({ length: 31 }, (_, i) => emptyEdits(`h${i}`));
  let history = [];
  for (const state of states) history = pushUndo(history, state);
  assert.equal(history.length, UNDO_LIMIT);
  assert.equal(UNDO_LIMIT, 30);
  assert.deepEqual(history.map((e) => e.sourceHash), states.slice(1).map((e) => e.sourceHash));
  assert.equal(history.at(-1), states.at(-1));
  assert.deepEqual(pushUndo([states[0]], states[1], 1), [states[1]]);
});

test("a wording change recorded after a hide still undoes to the hidden CV", () => {
  const { doc } = studio();
  const before = emptyEdits("h1");
  const hide = applyRecordedEdit(before, { type: "toggle", id: "s2i0b2" }, doc, []);
  const wording = applyRecordedEdit(hide.edits, { type: "use", id: "s2i0b0", use: { kind: "base" } }, doc, hide.history);
  assert.ok(wording.edits.hidden.includes("s2i0b2"));
  assert.equal(wording.edits.use.s2i0b0.kind, "base");
  const undone = wording.history.at(-1);
  assert.ok(undone.hidden.includes("s2i0b2"));
  assert.equal(undone.use.s2i0b0, undefined);
});

test("clicking the wording that is already selected records nothing", () => {
  const { doc } = studio();
  const before = emptyEdits("h1");
  const first = applyRecordedEdit(before, { type: "use", id: "s2i0b0", use: { kind: "base" } }, doc, []);
  assert.equal(first.recorded, true);
  const again = applyRecordedEdit(first.edits, { type: "use", id: "s2i0b0", use: { kind: "base" } }, doc, first.history);
  assert.equal(again.recorded, false);
  assert.equal(again.edits, first.edits);
  assert.equal(again.history, first.history);
  assert.equal(again.history.at(-1).use.s2i0b0, undefined);
  const custom = applyRecordedEdit(first.edits, { type: "use", id: "s2i0b0", use: { kind: "custom", text: "Led the model registry", keywords: ["MLOps"] } }, doc, first.history);
  assert.equal(custom.recorded, true);
  const sameCustom = applyRecordedEdit(custom.edits, { type: "use", id: "s2i0b0", use: { kind: "custom", text: "Led the model registry", keywords: ["MLOps"] } }, doc, custom.history);
  assert.equal(sameCustom.recorded, false);
  assert.equal(sameCustom.history, custom.history);
});

test("clicking the selected preset or resetting an untouched CV records nothing", () => {
  const { doc } = studio();
  const before = emptyEdits("h1");
  const sameLength = applyRecordedEdit(before, { type: "preset", preset: { length: "full" } }, doc, []);
  assert.equal(sameLength.recorded, false);
  assert.equal(sameLength.edits, before);
  const sameTone = applyRecordedEdit(before, { type: "preset", preset: { tone: "tailored" } }, doc, []);
  assert.equal(sameTone.recorded, false);
  const reset = applyRecordedEdit(before, { type: "reset" }, doc, []);
  assert.equal(reset.recorded, false);
  assert.equal(reset.edits, before);

  const onePage = applyRecordedEdit(before, { type: "preset", preset: { length: "one-page" } }, doc, []);
  assert.equal(onePage.recorded, true);
  const again = applyRecordedEdit(onePage.edits, { type: "preset", preset: { length: "one-page" } }, doc, onePage.history);
  assert.equal(again.recorded, false);
  assert.equal(again.history, onePage.history);
  const cleared = applyRecordedEdit(onePage.edits, { type: "reset" }, doc, onePage.history);
  assert.equal(cleared.recorded, true);
  assert.deepEqual(cleared.edits.preset, { length: "full", tone: "tailored" });
});

test("a wording change after undo is recorded against the restored CV", () => {
  const { doc } = studio();
  const before = emptyEdits("h1");
  const hide = applyRecordedEdit(before, { type: "toggle", id: "s2i0b2" }, doc, []);
  const restored = hide.history.at(-1);
  const history = hide.history.slice(0, -1);
  const wording = applyRecordedEdit(restored, { type: "use", id: "s2i0b0", use: { kind: "base" } }, doc, history);
  assert.equal(wording.history.at(-1), restored);
  assert.deepEqual(wording.edits.hidden, []);
  const undone = studioReducer(wording.edits, { type: "replace", edits: wording.history.at(-1) }, doc);
  assert.equal(undone, restored);
  assert.deepEqual(undone.hidden, []);
});

test("undo puts back the edits from before a hide", () => {
  const { doc } = studio();
  const before = emptyEdits("h1");
  const hidden = studioReducer(before, { type: "toggle", id: "s2i0b2" }, doc);
  assert.ok(hidden.hidden.includes("s2i0b2"));
  assert.deepEqual(studioReducer(hidden, { type: "replace", edits: before }, doc), before);
});

test("using the original wording, hiding, and restoring change the render and the coverage", () => {
  const { tree, doc } = studio();
  let edits = emptyEdits("h1");
  assert.deepEqual(resolveStudio(doc, edits).coverage, { present: ["MLOps", "Kubernetes", "Python", "Kafka"], missing: ["on-call"], pct: 80 });

  edits = studioReducer(edits, { type: "use", id: "s2i0b0", use: { kind: "base" } }, doc);
  edits = studioReducer(edits, { type: "toggle", id: "s2i0b2" }, doc);
  edits = studioReducer(edits, { type: "restore", item: "s2i0", index: 0 }, doc);
  edits = studioReducer(edits, { type: "toggle", id: "s1i1" }, doc);
  const { view, added, coverage } = resolveStudio(doc, edits);
  const html = renderBlocks(tree, view, { added });

  assert.deepEqual(visibleBullets(html), [
    "Applied AI engineer shipping MLOps systems.",
    "Led ML platform team (3 engineers), built model registry and feature store",
    "Designed fraud pipeline on Kafka & Flink",
    "Ran the on-call rotation for the model serving stack",
    "Built NLP pipeline",
  ]);
  assert.equal(htmlText(html).includes("Kubernetes"), false);
  assert.deepEqual(coverage, { present: ["MLOps", "Kafka", "on-call"], missing: ["Kubernetes", "Python"], pct: 60 });
});

test("moving a bullet reorders it in the render", () => {
  const { tree, doc } = studio();
  const siblings = ["s2i0b0", "s2i0b1", "s2i0b2"];
  const edits = studioReducer(emptyEdits("h1"), { type: "move", parent: "s2i0", id: "s2i0b2", by: -1, siblings }, doc);
  assert.deepEqual(edits.order, { s2i0: ["s2i0b0", "s2i0b2", "s2i0b1"] });
  const { view, added } = resolveStudio(doc, edits);
  assert.deepEqual(visibleBullets(renderBlocks(tree, view, { added })).slice(1, 4), [
    "Led MLOps platform team (3 engineers): model registry, feature store",
    "Mentored new engineers in Python",
    "Designed fraud pipeline on Kafka & Flink",
  ]);
});

// #7343: an added-back bullet used to be pinned after the tailored ones, in the
// editor and in the PDF, because it was never part of the item's order.
test("an added-back bullet moves among the tailored bullets, in the render too", () => {
  const { tree, doc } = studio();
  const id = restoredId("s2i0", 0);
  const siblings = ["s2i0b0", "s2i0b1", "s2i0b2", id];
  let edits = studioReducer(emptyEdits("h1"), { type: "restore", item: "s2i0", index: 0 }, doc);
  edits = studioReducer(edits, { type: "move", parent: "s2i0", id, by: -1, siblings }, doc);
  edits = studioReducer(edits, { type: "move", parent: "s2i0", id, by: -1, siblings: edits.order.s2i0 }, doc);
  assert.deepEqual(edits.order.s2i0, ["s2i0b0", id, "s2i0b1", "s2i0b2"]);

  const { view, added } = resolveStudio(doc, edits);
  assert.deepEqual(added, { s2i0: [{ id, text: "Ran the on-call rotation for the model serving stack" }] });
  const html = renderBlocks(tree, view, { added });
  assert.deepEqual(visibleBullets(html).slice(1, 5), [
    "Led MLOps platform team (3 engineers): model registry, feature store",
    "Ran the on-call rotation for the model serving stack",
    "Designed fraud pipeline on Kafka & Flink",
    "Mentored new engineers in Python",
  ]);
  assert.match(html, /<li>Led MLOps[^\n]*<\/li>\n {4}<li>Ran the on-call/, "the added bullet reuses the list's own spacing");
});

test("an added-back bullet with no saved position still lands after the tailored bullets", () => {
  const { tree, doc } = studio();
  const edits = studioReducer(emptyEdits("h1"), { type: "restore", item: "s2i0", index: 0 }, doc);
  const { view, added } = resolveStudio(doc, edits);
  assert.equal(visibleBullets(renderBlocks(tree, view, { added }))[4], "Ran the on-call rotation for the model serving stack");
});

test("removing an added-back bullet drops it from the order, so moves stay one click", () => {
  const { doc } = studio();
  const id = restoredId("s2i0", 0);
  let edits = studioReducer(emptyEdits("h1"), { type: "restore", item: "s2i0", index: 0 }, doc);
  edits = studioReducer(edits, { type: "move", parent: "s2i0", id, by: -1, siblings: ["s2i0b0", "s2i0b1", "s2i0b2", id] }, doc);
  edits = studioReducer(edits, { type: "unrestore", item: "s2i0", index: 0 }, doc);
  assert.deepEqual(edits.order.s2i0, ["s2i0b0", "s2i0b1", "s2i0b2"]);

  // An order saved before this fix can still name the removed bullet; a move skips it.
  const stale = { ...emptyEdits("h1"), order: { s2i0: ["s2i0b0", "s2i0b1", id, "s2i0b2"] } };
  const moved = studioReducer(stale, { type: "move", parent: "s2i0", id: "s2i0b2", by: -1, siblings: ["s2i0b0", "s2i0b1", "s2i0b2"] }, doc);
  assert.deepEqual(moved.order.s2i0, ["s2i0b0", "s2i0b2", "s2i0b1"]);
});

test("an added-back bullet can follow an entry's only tailored bullet", () => {
  const tree = parseBlocks(HTML);
  const item = tree.sections[2].items[1];
  const view = { hidden: new Set(), order: { [item.id]: ["x", item.bullets[0].id] }, text: {} };
  const out = renderBlocks(tree, view, { added: { [item.id]: [{ id: "x", text: "Shipped <the> thing" }] } });
  assert.deepEqual(parseBlocks(out).sections[2].items[1].bullets.map((b) => b.text), ["Shipped <the> thing", "Built NLP pipeline"]);
  assert.match(out, /<li>Shipped &lt;the&gt; thing<\/li>\n {4}<li>Built NLP pipeline<\/li>/);
});

test("the one-page preset hides trailing bullets until the user shows one again", () => {
  const { doc } = studio();
  const onePage = studioReducer(emptyEdits("h1"), { type: "preset", preset: { length: "one-page" } }, doc);
  assert.deepEqual([...resolveStudio(doc, onePage).view.hidden], []);
  const big = { ...doc, sections: doc.sections.map((s) => (s.kind === "experience" ? { ...s, items: s.items.map((i, k) => (k === 1 ? { ...i, bullets: [...i.bullets, { ...i.bullets[0], id: "x1" }, { ...i.bullets[0], id: "x2" }] } : i)) } : s)) };
  assert.deepEqual([...resolveStudio(big, onePage).view.hidden], ["x2"]);
  const shown = studioReducer(onePage, { type: "toggle", id: "x2" }, big);
  assert.deepEqual([...resolveStudio(big, shown).view.hidden], []);
  const full = studioReducer(onePage, { type: "preset", preset: { length: "full" } }, big);
  assert.deepEqual([...resolveStudio(big, full).view.hidden], []);
});

test("the conservative tone keeps originals only where the tailor rewrote heavily", () => {
  const { doc } = studio();
  const edits = studioReducer(emptyEdits("h1"), { type: "preset", preset: { tone: "conservative" } }, doc);
  assert.deepEqual(resolveStudio(doc, edits).view.text, {
    s0i0b0: "Full-stack AI engineer building production ML systems.",
  });
  assert.equal(doc.sections[2].items[0].bullets[0].change, "edited", "a light rewrite keeps its tailored wording");
});

test("edits saved against another version of the CV are dropped, not misapplied", () => {
  const saved = { ...emptyEdits("old"), hidden: ["s2i0b0"] };
  assert.deepEqual(parseEdits(saved, "new"), { edits: emptyEdits("new"), stale: true });
  assert.deepEqual(parseEdits(saved, "old").edits.hidden, ["s2i0b0"]);
  assert.deepEqual(parseEdits({ v: 1, sourceHash: "old", use: { a: { kind: "custom" }, b: { kind: "base" } } }, "old").edits.use, { b: { kind: "base" } });
});

test("wordDiff marks removed and inserted words and keeps a space between the runs", () => {
  assert.deepEqual(wordDiff("Led ML platform team", "Led MLOps platform team"), [
    { op: "same", text: "Led " },
    { op: "del", text: "ML" },
    { op: "same", text: " " },
    { op: "ins", text: "MLOps" },
    { op: "same", text: " platform team" },
  ]);
});

test("wordDiff does not glue a rewritten sentence", () => {
  const parts = wordDiff(
    "Coordinator who keeps a weekly review on time and writes the notes people actually read.",
    "Coordinator who keeps a weekly review on time, writes stakeholder updates, and turns a messy board into release notes people finish.",
  );
  const shown = parts.map((part) => part.text).join("");
  assert.equal(shown.includes("thewrites"), false);
  assert.equal(shown.includes("read.messy"), false);
  assert.match(shown, /the writes/);
  assert.match(shown, /read\. messy/);
});

test("htmlText collapses nested tag shapes so no live tag remains", () => {
  assert.equal(htmlText("<scr<script>ipt>alert(1)</script>"), "alert(1)");
  assert.equal(htmlText("<style>a{}</style>body"), "a{}body");
  assert.equal(htmlText("<style>a{}</style>body").includes("<"), false);
});

test("parseEdits fills missing custom.keywords so shown.keywords.forEach cannot throw", () => {
  const raw = { v: 1, sourceHash: "h1", use: { s0i0b0: { kind: "custom", text: "rewrote" } } };
  const { edits } = parseEdits(raw, "h1");
  assert.deepEqual(edits.use.s0i0b0, { kind: "custom", text: "rewrote", keywords: [] });
});

test("parseEdits returns null for a body that is not a v1 edits object", () => {
  assert.equal(parseEdits({}, "h1"), null);
  assert.equal(parseEdits(undefined, "h1"), null);
  assert.equal(parseEdits({ v: 1, hidden: ["s2i0b0"] }, "h1"), null);
  assert.deepEqual(parseEdits({ v: 1, sourceHash: "h1" }, "h1"), { edits: emptyEdits("h1"), stale: false });
});

test("a summary section whose summary-text is not a div parses with no items", () => {
  const html = HTML.replace('<div class="summary-text">Applied AI engineer shipping MLOps systems.</div>', '<p class="summary-text">Applied AI engineer shipping MLOps systems.</p>');
  const summary = parseBlocks(html).sections[0];
  assert.equal(summary.title, "Professional Summary");
  assert.equal(summary.kind, "summary");
  assert.deepEqual(summary.items, []);
});

test("hiding a whole section drops it from the render and from the coverage", () => {
  const { tree, doc } = studio();
  const edits = studioReducer(emptyEdits("h1"), { type: "toggle", id: "s1" }, doc);
  const { view, added, coverage } = resolveStudio(doc, edits);
  const text = htmlText(renderBlocks(tree, view, { added }));
  assert.equal(text.includes("Core Competencies"), false);
  assert.equal(text.includes("Kubernetes"), false);
  assert.deepEqual(coverage.missing, ["Kubernetes", "on-call"]);
});

test("an entry the tailor left without bullets offers no base bullets to restore", () => {
  const html = HTML.replace(/<ul>\s*<li>Built NLP pipeline<\/li>\s*<\/ul>/, "");
  const tree = parseBlocks(html);
  const base = parseBaseCv(CV_MD, cvMarkdown);
  const doc = buildStudioDoc({ tree, base, keywords: KEYWORDS, sourceHash: "h1", keywordsIn, itemText: () => "", fixedText: "" });
  const entry = doc.sections[2].items[1];
  assert.equal(entry.label.includes("DataStartup"), true);
  assert.deepEqual(entry.bullets, []);
  assert.deepEqual(entry.restorable, []);
});

test("an entry's label survives a company name rendered as a link", () => {
  const work = parseBlocks(GROUPED_HTML).sections.find((s) => s.kind === "experience");
  assert.equal(work.items[0].label, "PlanMyRounds");
  assert.equal(work.items[1].label, "Kiki");
});

test("a grouped company's roles fall back to the shared heading's label, and hiding an earlier entry keeps the heading with its group", () => {
  const tree = parseBlocks(GROUPED_HTML);
  const work = tree.sections.find((s) => s.kind === "experience");
  assert.equal(work.items[2].label, "Xalts");
  assert.equal(work.items[3].label, "Xalts");

  const kiki = work.items[1];
  const view = { hidden: new Set([kiki.id]), order: {}, text: {} };
  const text = htmlText(renderBlocks(tree, view));
  assert.equal(text.includes("Kiki"), false);
  const xaltsAt = text.indexOf("Xalts");
  const roleOneAt = text.indexOf("Role one bullet");
  const roleTwoAt = text.indexOf("Role two bullet");
  assert.ok(xaltsAt > -1 && xaltsAt < roleOneAt && roleOneAt < roleTwoAt, "the Xalts heading stays above its first visible role, not pushed down to the second");
});

test("wordDiff keeps a trailing comma apart from its word", () => {
  assert.deepEqual(wordDiff("Built the feature store", "Built the feature store, model monitoring"), [
    { op: "same", text: "Built the feature store" },
    { op: "ins", text: ", model monitoring" },
  ]);
});

test("wordDiff folds a short unchanged run only when it sits between a deletion and an insertion", () => {
  assert.deepEqual(wordDiff("built internal MLOps tooling: model registry", "as technical lead, mentoring the model registry"), [
    { op: "del", text: "built internal MLOps tooling:" },
    { op: "same", text: " " },
    { op: "ins", text: "as technical lead, mentoring" },
    { op: "same", text: " " },
    { op: "ins", text: "the " },
    { op: "same", text: "model registry" },
  ]);
});

test("wordDiff keeps a short unchanged run between two insertions out of both change runs", () => {
  assert.deepEqual(wordDiff("alpha gamma", "alpha beta, gamma delta"), [
    { op: "same", text: "alpha " },
    { op: "ins", text: "beta, " },
    { op: "same", text: "gamma" },
    { op: "ins", text: " delta" },
  ]);
});
