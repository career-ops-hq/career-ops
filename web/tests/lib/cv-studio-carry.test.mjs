// Edits saved against one tailored CV carry over to a regenerated one by what
// they pointed at (section, entry, bullet text), never by block position.
// Run from web/: node --test tests/lib/cv-studio-carry.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";
import { parseBlocks, renderBlocks, htmlText } from "../../src/lib/cv-studio/html-blocks.mjs";
import { parseBaseCv } from "../../src/lib/cv-studio/base-cv.mjs";
import * as cvMarkdown from "../../../lib/cv-markdown.mjs";
import { anchorEdits, bulletShown, buildStudioDoc, emptyEdits, parseEdits, resolveStudio, studioReducer, withoutAnchors } from "../../src/lib/cv-studio/studio.mjs";

const { loadStudio } = await import("../../src/lib/cv-studio/server.ts");

const HTML = `<html><head><style>.page{}</style></head><body><div class="page">
  <div class="header"><h1>Jordan Rivera</h1></div>
  <div class="section">
    <div class="section-title">Work Experience</div>
    <div class="job">
  <div class="job-header"><span class="job-company">TechFin Corp</span><span class="job-period">2020-2024</span></div>
  <ul>
    <li>Led MLOps platform team (3 engineers)</li>
    <li>Designed fraud pipeline on Kafka &amp; Flink</li>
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

## Work Experience

### TechFin Corp -- Austin, TX

- Led ML platform team (3 engineers), built model registry and feature store
- Designed fraud pipeline on Kafka & Flink
- Ran the on-call rotation for the model serving stack

### DataStartup Inc -- Remote

- Built NLP pipeline
`;

// Regenerated CV: a new section before Work Experience, and a new bullet at
// the top of TechFin, so every block id shifted.
const V2_HTML = HTML.replace(
  `<div class="section">
    <div class="section-title">Work Experience</div>`,
  `<div class="section">
    <div class="section-title">Core Competencies</div>
    <div class="competencies-grid">
      <span class="competency-tag">MLOps</span>
    </div>
  </div>
  <div class="section">
    <div class="section-title">Work Experience</div>`,
).replace(
  `<ul>
    <li>Led MLOps platform team (3 engineers)</li>`,
  `<ul>
    <li>Shipped the new order service</li>
    <li>Led MLOps platform team (3 engineers)</li>`,
);

function docOf(html, sourceHash, cvMd = CV_MD) {
  const tree = parseBlocks(html);
  const base = parseBaseCv(cvMd, cvMarkdown);
  return buildStudioDoc({ tree, base, keywords: [], sourceHash, keywordsIn: () => [], itemText: () => "", fixedText: "" });
}

test("anchorEdits records what each edit pointed at and nothing else", () => {
  const doc = docOf(HTML, "h1");
  let edits = emptyEdits("h1");
  edits = studioReducer(edits, { type: "toggle", id: "s0i0b1" }, doc);
  edits = studioReducer(edits, { type: "restore", item: "s0i0", index: 0 }, doc);
  const anchored = anchorEdits(edits, doc);
  assert.deepEqual(Object.keys(anchored.anchors).sort(), ["s0i0", "s0i0b1", "s0i0r0"]);
  assert.deepEqual(anchored.anchors.s0i0b1, {
    t: "bullet",
    section: { title: "Work Experience", kind: "experience" },
    item: { kind: "entry", label: "TechFin Corp" },
    tailored: "Designed fraud pipeline on Kafka & Flink",
    base: "Designed fraud pipeline on Kafka & Flink",
  });
  assert.deepEqual(anchored.anchors.s0i0, {
    t: "item",
    section: { title: "Work Experience", kind: "experience" },
    kind: "entry",
    label: "TechFin Corp",
  });
  assert.deepEqual(anchored.anchors.s0i0r0, {
    t: "restored",
    item: { section: { title: "Work Experience", kind: "experience" }, kind: "entry", label: "TechFin Corp" },
    text: "Ran the on-call rotation for the model serving stack",
  });
});

test("withoutAnchors drops the anchors so the revision hash only covers edits", () => {
  const doc = docOf(HTML, "h1");
  const anchored = anchorEdits(studioReducer(emptyEdits("h1"), { type: "toggle", id: "s0i0b1" }, doc), doc);
  const bare = withoutAnchors(anchored);
  assert.equal("anchors" in bare, false);
  const { anchors: _anchors, ...expected } = anchored;
  assert.deepEqual(bare, expected);
  assert.equal(JSON.stringify(bare).includes('"anchors"'), false);
});

test("preset, hide, show, reorder, added-back originals and use-original carry over by anchor", () => {
  const doc1 = docOf(HTML, "h1");
  let edits = emptyEdits("h1");
  edits = studioReducer(edits, { type: "preset", preset: { length: "one-page", tone: "conservative" } }, doc1);
  edits = studioReducer(edits, { type: "toggle", id: "s0i0b1" }, doc1);
  edits = studioReducer(edits, { type: "move", parent: "s0i0", id: "s0i0b1", by: -1, siblings: ["s0i0b0", "s0i0b1"] }, doc1);
  edits = studioReducer(edits, { type: "restore", item: "s0i0", index: 0 }, doc1);
  edits = studioReducer(edits, { type: "use", id: "s0i0b1", use: { kind: "base" } }, doc1);
  assert.deepEqual(edits.order, { s0i0: ["s0i0b1", "s0i0b0"] });
  const anchored = anchorEdits(edits, doc1);
  const doc2 = docOf(V2_HTML, "h2");
  const parsed = parseEdits(JSON.parse(JSON.stringify(anchored)), "h2", doc2);
  assert.equal(parsed.stale, true);
  assert.deepEqual(parsed.unmatched, []);
  assert.deepEqual(parsed.edits.preset, { length: "one-page", tone: "conservative" });
  // s1i0 is TechFin in the new CV; b0 is its new bullet, so the old bullets shifted by one.
  assert.deepEqual(parsed.edits.hidden, ["s1i0b2"]);
  assert.deepEqual(parsed.edits.use, { s1i0b2: { kind: "base" } });
  assert.deepEqual(parsed.edits.restored, { s1i0: [0] });
  // The saved order carries, and the new bullet goes at the end.
  assert.deepEqual(parsed.edits.order, { s1i0: ["s1i0b2", "s1i0b1", "s1i0b0", "s1i0r0"] });
  const { view } = resolveStudio(doc2, parsed.edits);
  assert.deepEqual([...view.hidden].sort(), ["s1i0b2"]);
});

test("a match that is not unique goes to the unmatched list, not the first candidate", () => {
  const oneRole = `<html><body><div class="section">
    <div class="section-title">Work Experience</div>
    <div class="job"><div class="job-header"><span class="job-company">Xalts</span></div><ul><li>Role one bullet.</li></ul></div>
  </div></body></html>`;
  const twoRoles = `<html><body><div class="section">
    <div class="section-title">Work Experience</div>
    <div class="job"><div class="job-header"><span class="job-company">Xalts</span></div><ul><li>Role one bullet.</li></ul></div>
    <div class="job"><div class="job-header"><span class="job-company">Xalts</span></div><ul><li>Role two bullet.</li></ul></div>
  </div></body></html>`;
  const doc1 = docOf(oneRole, "h1", "");
  const anchored = anchorEdits(studioReducer(emptyEdits("h1"), { type: "toggle", id: "s0i0b0" }, doc1), doc1);
  const doc2 = docOf(twoRoles, "h2", "");
  const parsed = parseEdits(anchored, "h2", doc2);
  assert.deepEqual(parsed.edits.hidden, []);
  assert.deepEqual(parsed.unmatched, ['hide "Role one bullet." in Xalts (Work Experience)']);
});

test("an edit whose bullet is gone is listed, and custom wording is not carried silently", () => {
  const withExtra = HTML.replace("<li>Built NLP pipeline</li>", "<li>Built NLP pipeline</li>\n    <li>Invented metric line</li>");
  const doc1 = docOf(withExtra, "h1");
  let edits = studioReducer(emptyEdits("h1"), { type: "toggle", id: "s0i1b1" }, doc1);
  edits = studioReducer(edits, { type: "use", id: "s0i0b1", use: { kind: "custom", text: "Rewrote this line", keywords: [] } }, doc1);
  const anchored = anchorEdits(edits, doc1);
  const doc2 = docOf(HTML, "h2");
  const parsed = parseEdits(anchored, "h2", doc2);
  assert.deepEqual(parsed.edits.hidden, []);
  assert.deepEqual(parsed.edits.use, {});
  assert.deepEqual(parsed.unmatched, [
    'hide "Invented metric line" in DataStartup Inc (Work Experience)',
    'custom wording "Rewrote this line" for "Designed fraud pipeline on Kafka & Flink" in TechFin Corp (Work Experience)',
  ]);
});

test("an added-back original the new CV already carries is skipped, not restored twice", () => {
  const doc1 = docOf(HTML, "h1");
  const anchored = anchorEdits(studioReducer(emptyEdits("h1"), { type: "restore", item: "s0i0", index: 0 }, doc1), doc1);
  const v2 = HTML.replace("<li>Designed fraud pipeline on Kafka &amp; Flink</li>", "<li>Designed fraud pipeline on Kafka &amp; Flink</li>\n    <li>Ran the on-call rotation for the model serving stack</li>");
  const doc2 = docOf(v2, "h2");
  const parsed = parseEdits(anchored, "h2", doc2);
  assert.deepEqual(parsed.edits.restored, {});
  assert.deepEqual(parsed.unmatched, []);
});

test("a hide of an added-back original that is now a regular bullet follows the text", () => {
  const doc1 = docOf(HTML, "h1");
  let edits = studioReducer(emptyEdits("h1"), { type: "restore", item: "s0i0", index: 0 }, doc1);
  edits = { ...edits, hidden: ["s0i0r0"] };
  const anchored = anchorEdits(edits, doc1);
  const v2 = HTML.replace("<li>Designed fraud pipeline on Kafka &amp; Flink</li>", "<li>Designed fraud pipeline on Kafka &amp; Flink</li>\n    <li>Ran the on-call rotation for the model serving stack</li>");
  const doc2 = docOf(v2, "h2");
  const parsed = parseEdits(anchored, "h2", doc2);
  assert.deepEqual(parsed.edits.restored, {});
  assert.deepEqual(parsed.edits.hidden, ["s0i0b2"]);
  assert.deepEqual(parsed.unmatched, []);
});

test("edits saved before anchors existed are still dropped rather than misapplied", () => {
  const raw = { ...emptyEdits("old"), hidden: ["s0i0b1"] };
  delete raw.anchors;
  const doc2 = docOf(V2_HTML, "h2");
  assert.deepEqual(parseEdits(raw, "h2", doc2), { edits: emptyEdits("h2"), stale: true });
});

const ROOT_HTML = `<html><body>
  <div class="section"><div class="section-title">Work Experience</div>
    <div class="job"><div class="job-header"><span class="job-company">Acme</span></div><ul><li>Built things</li></ul></div>
  </div>
  <div class="section"><div class="section-title">Leadership</div>
    <div class="job"><div class="job-header"><span class="job-company">Club</span></div><ul><li>Led the club</li></ul></div>
  </div>
</body></html>`;

const ROOT_V2_HTML = ROOT_HTML.replace(
  `<div class="section"><div class="section-title">Work Experience</div>`,
  `<div class="section"><div class="section-title">Summary</div><div class="summary-text">Engineer.</div></div>\n  <div class="section"><div class="section-title">Work Experience</div>`,
);

const ROOT_SHRUNK = ROOT_HTML.replace(
  `\n  <div class="section"><div class="section-title">Leadership</div>\n    <div class="job"><div class="job-header"><span class="job-company">Club</span></div><ul><li>Led the club</li></ul></div>\n  </div>`,
  "",
);

test("an added-back original is not present when only a new bullet's base matches it", () => {
  const doc1 = docOf(HTML, "h1");
  const anchored = anchorEdits(studioReducer(emptyEdits("h1"), { type: "restore", item: "s0i0", index: 0 }, doc1), doc1);
  const v2 = HTML.replace(
    "<li>Designed fraud pipeline on Kafka &amp; Flink</li>",
    "<li>Designed fraud pipeline on Kafka &amp; Flink</li>\n    <li>Managed the on-call rotation for the model serving stack</li>",
  );
  const doc2 = docOf(v2, "h2");
  const parsed = parseEdits(anchored, "h2", doc2);
  assert.deepEqual(parsed.edits.restored, {});
  assert.deepEqual(parsed.unmatched, ['restore original "Ran the on-call rotation for the model serving stack" in TechFin Corp (Work Experience)']);
});

test("an explicit Tailored choice carries over and stays visible under the conservative tone", () => {
  const doc1 = docOf(HTML, "h1");
  let edits = studioReducer(emptyEdits("h1"), { type: "preset", preset: { tone: "conservative" } }, doc1);
  edits = studioReducer(edits, { type: "use", id: "s0i0b0", use: { kind: "tailored" } }, doc1);
  const anchored = anchorEdits(edits, doc1);
  const doc2 = docOf(V2_HTML, "h2");
  const parsed = parseEdits(anchored, "h2", doc2);
  assert.deepEqual(parsed.unmatched, []);
  assert.deepEqual(parsed.edits.use, { s1i0b1: { kind: "tailored" } });
  const bullet = doc2.sections[1].items[0].bullets[1];
  assert.equal(bullet.tailored, "Led MLOps platform team (3 engineers)");
  const shown = bulletShown(bullet, parsed.edits);
  assert.equal(shown.source, "tailored");
  assert.equal(shown.text, "Led MLOps platform team (3 engineers)");
});

test("an explicit Tailored choice whose bullet is gone is reported", () => {
  const doc1 = docOf(HTML, "h1");
  const anchored = anchorEdits(studioReducer(emptyEdits("h1"), { type: "use", id: "s0i0b0", use: { kind: "tailored" } }, doc1), doc1);
  const doc2 = docOf(HTML.replace("<li>Led MLOps platform team (3 engineers)</li>", ""), "h2");
  const parsed = parseEdits(anchored, "h2", doc2);
  assert.deepEqual(parsed.edits.use, {});
  assert.deepEqual(parsed.unmatched, ['use the tailored wording for "Led MLOps platform team (3 engineers)" in TechFin Corp (Work Experience)']);
});

test("section reorder under root carries over and appends new sections", () => {
  const doc1 = docOf(ROOT_HTML, "h1", "");
  const edits = studioReducer(emptyEdits("h1"), { type: "move", parent: "root", id: "s0", by: 1, siblings: ["s0", "s1"] }, doc1);
  assert.deepEqual(edits.order, { root: ["s1", "s0"] });
  const anchored = anchorEdits(edits, doc1);
  assert.deepEqual(anchored.anchors.root, { t: "root" });
  const doc2 = docOf(ROOT_V2_HTML, "h2", "");
  assert.equal(doc2.sections.length, 3);
  const parsed = parseEdits(anchored, "h2", doc2);
  assert.deepEqual(parsed.unmatched, []);
  assert.deepEqual(parsed.edits.order, { root: ["s2", "s1", "s0"] });
});

test("a missing section in a saved root order is reported", () => {
  const doc1 = docOf(ROOT_HTML, "h1", "");
  const anchored = anchorEdits(studioReducer(emptyEdits("h1"), { type: "move", parent: "root", id: "s0", by: 1, siblings: ["s0", "s1"] }, doc1), doc1);
  const doc2 = docOf(ROOT_SHRUNK, "h2", "");
  const parsed = parseEdits(anchored, "h2", doc2);
  assert.deepEqual(parsed.edits.order, {});
  assert.deepEqual(parsed.unmatched, ['move section "Leadership"']);
});

test("full custom wording is listed when it cannot be carried", () => {
  const long = "Rewrote this line into a much longer wording so the unmatched notice must show every word for the user to copy back";
  const doc1 = docOf(HTML, "h1");
  const anchored = anchorEdits(studioReducer(emptyEdits("h1"), { type: "use", id: "s0i0b1", use: { kind: "custom", text: long, keywords: [] } }, doc1), doc1);
  const doc2 = docOf(HTML.replace("<li>Designed fraud pipeline on Kafka &amp; Flink</li>", ""), "h2");
  const parsed = parseEdits(anchored, "h2", doc2);
  assert.equal(long.length > 60, true);
  assert.deepEqual(parsed.unmatched, [`custom wording "${long}" for "Designed fraud pipeline on Kafka & Flink" in TechFin Corp (Work Experience)`]);
});

test("saved moves are reported when the new list has too few children to keep an order", () => {
  const doc1 = docOf(HTML, "h1");
  const anchored = anchorEdits(studioReducer(emptyEdits("h1"), { type: "move", parent: "s0i0", id: "s0i0b1", by: -1, siblings: ["s0i0b0", "s0i0b1"] }, doc1), doc1);
  const doc2 = docOf(HTML.replace("<li>Designed fraud pipeline on Kafka &amp; Flink</li>", ""), "h2");
  const parsed = parseEdits(anchored, "h2", doc2);
  assert.deepEqual(parsed.edits.order, {});
  assert.deepEqual(parsed.unmatched, ['move "Designed fraud pipeline on Kafka & Flink" in TechFin Corp (Work Experience)']);
});

const ACME_ONE_BULLET = `<html><body><div class="section">
    <div class="section-title">Work Experience</div>
    <div class="job"><div class="job-header"><span class="job-company">Acme</span></div><ul><li>Built the data pipeline</li></ul></div>
  </div></body></html>`;

const ACME_MD = `# Jordan Rivera

## Work Experience

### Acme -- Remote

- Built the data pipeline
`;

test("an anchor that does not identify one block in the saved doc is reported, not carried onto a survivor", () => {
  const twoRoles = `<html><body><div class="section">
    <div class="section-title">Work Experience</div>
    <div class="job"><div class="job-header"><span class="job-company">Acme</span></div><ul><li>Role one bullet.</li></ul></div>
    <div class="job"><div class="job-header"><span class="job-company">Acme</span></div><ul><li>Role two bullet.</li></ul></div>
  </div></body></html>`;
  const oneRole = `<html><body><div class="section">
    <div class="section-title">Work Experience</div>
    <div class="job"><div class="job-header"><span class="job-company">Acme</span></div><ul><li>Role one bullet.</li></ul></div>
  </div></body></html>`;
  const doc1 = docOf(twoRoles, "h1", "");
  const anchored = anchorEdits(studioReducer(emptyEdits("h1"), { type: "toggle", id: "s0i1" }, doc1), doc1);
  assert.equal(anchored.anchors.s0i1.ambiguous, true);
  const doc2 = docOf(oneRole, "h2", "");
  const parsed = parseEdits(JSON.parse(JSON.stringify(anchored)), "h2", doc2);
  assert.deepEqual(parsed.edits.hidden, []);
  assert.deepEqual(parsed.unmatched, ['hide "Acme" in Work Experience']);
});

test("duplicate tailored bullets in the new CV are reported, not resolved through the base fallback", () => {
  const doc1 = docOf(ACME_ONE_BULLET, "h1", ACME_MD);
  const anchored = anchorEdits(studioReducer(emptyEdits("h1"), { type: "toggle", id: "s0i0b0" }, doc1), doc1);
  const twoSame = ACME_ONE_BULLET.replace("<li>Built the data pipeline</li>", "<li>Built the data pipeline</li><li>Built the data pipeline</li>");
  const doc2 = docOf(twoSame, "h2", ACME_MD);
  assert.equal(doc2.sections[0].items[0].bullets.length, 2);
  assert.equal(doc2.sections[0].items[0].bullets[1].base, null);
  const parsed = parseEdits(JSON.parse(JSON.stringify(anchored)), "h2", doc2);
  assert.deepEqual(parsed.edits.hidden, []);
  assert.deepEqual(parsed.unmatched, ['hide "Built the data pipeline" in Acme (Work Experience)']);
});

const COLLIDE_OLD_HTML = `<html><body><div class="section">
    <div class="section-title">Work Experience</div>
    <div class="job"><div class="job-header"><span class="job-company">Acme</span></div><ul>
      <li>Alpha ledger project</li>
      <li>Beta ledger project</li>
    </ul></div>
  </div></body></html>`;

const COLLIDE_MD = `# Jordan Rivera

## Work Experience

### Acme -- Remote

- Alpha ledger project
- Beta ledger project
`;

// The regenerated CV has one bullet: Alpha's tailored wording on Beta's original.
function collidedDoc() {
  const doc = docOf(COLLIDE_OLD_HTML.replace("<li>Beta ledger project</li>", ""), "h2", COLLIDE_MD);
  const bullet = doc.sections[0].items[0].bullets[0];
  assert.equal(bullet.tailored, "Alpha ledger project");
  bullet.base = "Beta ledger project";
  return doc;
}

test("two saved use choices that land on one bullet are both reported, not overwritten", () => {
  const doc1 = docOf(COLLIDE_OLD_HTML, "h1", COLLIDE_MD);
  let edits = studioReducer(emptyEdits("h1"), { type: "use", id: "s0i0b0", use: { kind: "tailored" } }, doc1);
  edits = studioReducer(edits, { type: "use", id: "s0i0b1", use: { kind: "base" } }, doc1);
  const anchored = anchorEdits(edits, doc1);
  const parsed = parseEdits(JSON.parse(JSON.stringify(anchored)), "h2", collidedDoc());
  assert.deepEqual(parsed.edits.use, {});
  assert.deepEqual(parsed.unmatched, [
    'use the tailored wording for "Alpha ledger project" in Acme (Work Experience)',
    'use the original wording for "Beta ledger project" in Acme (Work Experience)',
  ]);
});

test("a show and a hide that land on one bullet are both reported, not one silently winning", () => {
  const doc1 = docOf(COLLIDE_OLD_HTML, "h1", COLLIDE_MD);
  const edits = { ...emptyEdits("h1"), shown: ["s0i0b0"], hidden: ["s0i0b1"] };
  const anchored = anchorEdits(edits, doc1);
  const parsed = parseEdits(JSON.parse(JSON.stringify(anchored)), "h2", collidedDoc());
  assert.deepEqual(parsed.edits.hidden, []);
  assert.deepEqual(parsed.edits.shown, []);
  assert.deepEqual(parsed.unmatched, [
    'hide "Beta ledger project" in Acme (Work Experience)',
    'show "Alpha ledger project" in Acme (Work Experience)',
  ]);
});

test("identical choices that land on one bullet merge into one edit", () => {
  const doc1 = docOf(COLLIDE_OLD_HTML, "h1", COLLIDE_MD);
  let edits = studioReducer(emptyEdits("h1"), { type: "use", id: "s0i0b0", use: { kind: "tailored" } }, doc1);
  edits = studioReducer(edits, { type: "use", id: "s0i0b1", use: { kind: "tailored" } }, doc1);
  const anchored = anchorEdits(edits, doc1);
  const parsed = parseEdits(JSON.parse(JSON.stringify(anchored)), "h2", collidedDoc());
  assert.deepEqual(parsed.edits.use, { s0i0b0: { kind: "tailored" } });
  assert.deepEqual(parsed.unmatched, []);
});

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cv-studio-carry-"));
  fs.mkdirSync(path.join(root, "output"));
  fs.mkdirSync(path.join(root, "reports"));
  fs.mkdirSync(path.join(root, "data"));
  fs.writeFileSync(path.join(root, "reports", "042-acme-analyst-2026-03-01.md"), "# Evaluation: Acme -- Analyst\n");
  const env = {
    CAREER_OPS_ROOT: root,
    CAREER_OPS_CODE_ROOT: REPO_ROOT,
    CAREER_OPS_PDF_INDEX: path.join(root, "data", "pdf-index.tsv"),
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const cleanup = () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  };
  return { root, cleanup };
}

test("loadStudio carries anchored edits across a regenerated CV and reports what did not match", async () => {
  const { root, cleanup } = workspace();
  try {
    const html = "output/cv-acme.html";
    const pdf = "output/cv-acme-2026-03-01.pdf";
    fs.writeFileSync(path.join(root, pdf), "%PDF");
    fs.writeFileSync(path.join(root, html), HTML);
    fs.writeFileSync(
      path.join(root, "data", "pdf-index.tsv"),
      `# report\tpdf\thtml\tformat\tdate\tkind\n42\t${pdf}\t${html}\tletter\t2026-03-01\tcv\n`,
    );
    const oldHash = crypto.createHash("sha256").update(HTML).digest("hex").slice(0, 16);
    const doc1 = docOf(HTML, oldHash, "");
    let edits = studioReducer(emptyEdits(oldHash), { type: "preset", preset: { length: "one-page" } }, doc1);
    edits = studioReducer(edits, { type: "toggle", id: "s0i0b1" }, doc1);
    const editsFile = path.join(root, ".career-ops-web", "cv-studio", "042.json");
    fs.mkdirSync(path.dirname(editsFile), { recursive: true });
    fs.writeFileSync(editsFile, JSON.stringify(anchorEdits(edits, doc1), null, 2));

    fs.writeFileSync(path.join(root, html), V2_HTML);
    const load = await loadStudio("42");
    assert.equal(load.ok, true);
    if (!load.ok) return;
    assert.equal(load.stale, true);
    assert.deepEqual(load.unmatched, []);
    assert.deepEqual(load.edits.preset, { length: "one-page", tone: "tailored" });
    assert.deepEqual(load.edits.hidden, ["s1i0b2"]);
    const text = htmlText(renderBlocks(load.tree, resolveStudio(load.doc, load.edits).view));
    assert.equal(text.includes("Designed fraud pipeline"), false);
    assert.equal(text.includes("Led MLOps platform team"), true);
  } finally {
    cleanup();
  }
});

test("a hide and a wording choice that land on one bullet merge when they do not conflict", () => {
  const doc1 = docOf(COLLIDE_OLD_HTML, "h1", COLLIDE_MD);
  let edits = { ...emptyEdits("h1"), hidden: ["s0i0b0"] };
  edits = studioReducer(edits, { type: "use", id: "s0i0b1", use: { kind: "tailored" } }, doc1);
  const anchored = anchorEdits(edits, doc1);
  const parsed = parseEdits(JSON.parse(JSON.stringify(anchored)), "h2", collidedDoc());
  assert.deepEqual(parsed.edits.hidden, ["s0i0b0"]);
  assert.deepEqual(parsed.edits.use, { s0i0b0: { kind: "tailored" } });
  assert.deepEqual(parsed.unmatched, []);
});
