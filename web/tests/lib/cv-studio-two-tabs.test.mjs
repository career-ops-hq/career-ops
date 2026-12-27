// CV Studio saves every edit as one document. A tab that loaded before another
// tab saved used to replace that tab's edits, and both pages said Saved. A
// revision from the GET lets the later save stop instead. Saves from the same
// tab still pass while an earlier reply is on its way, and a save with no
// revision still works.
//
// Run: node --test tests/lib/cv-studio-two-tabs.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { register } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const adapter = "data:text/javascript,export const NextResponse = Response;";
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return { url: ${JSON.stringify(adapter)}, shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);

const { GET, PUT, POST } = await import("../../src/app/api/cv-studio/[n]/route.ts");
const { recordPdfExport } = await import("../../src/lib/cv-studio/server.ts");

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const cvHtml = (first) => `<html><body><div class="section"><div class="section-title">Work Experience</div>
<div class="job"><div class="job-header"><span class="job-company">Northwind Traders</span></div>
<ul><li>${first}</li><li>Led the billing rewrite</li><li>Ran the support rota</li></ul></div></div></body></html>`;

function studio(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cv-studio-tabs-"));
  for (const dir of ["output", "reports", "data"]) fs.mkdirSync(path.join(root, dir));
  fs.writeFileSync(path.join(root, "reports", "042-northwind-traders-2026-03-01.md"), "# Evaluation: Northwind Traders -- Analyst\n");
  const html = path.join(root, "output", "cv-northwind-traders.html");
  fs.writeFileSync(html, cvHtml("Built the order ledger"));
  const env = { CAREER_OPS_ROOT: root, CAREER_OPS_CODE_ROOT: REPO_ROOT, CAREER_OPS_PDF_INDEX: path.join(root, "data", "pdf-index.tsv") };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const file = path.join(root, ".career-ops-web", "cv-studio", "042.json");
  return { root, html, hidden: () => JSON.parse(fs.readFileSync(file, "utf8")).hidden };
}

const context = { params: Promise.resolve({ n: "42" }) };
const request = (method, body) =>
  new Request("http://fixture.invalid/api/cv-studio/42", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

let tabs = 0;
async function openTab() {
  const loaded = await (await GET(new Request("http://fixture.invalid/api/cv-studio/42"), context)).json();
  const tab = `tab-${++tabs}`;
  let rev = 0;
  const hide = (hidden, revision, handler = PUT, extra = {}) =>
    handler(request(handler === PUT ? "PUT" : "POST", { ...extra, edits: { ...loaded.edits, hidden }, tab, rev: ++rev, revision }), context);
  return { id: tab, loaded, hide };
}

test("a tab opened before another tab's save does not replace its edits", async (t) => {
  const { hidden } = studio(t);
  const a = await openTab();
  const b = await openTab();
  assert.equal((await a.hide(["s0i0b0"], a.loaded.revision)).status, 200);

  const late = await b.hide(["s0i0b2"], b.loaded.revision);
  assert.equal(late.status, 409);
  assert.deepEqual(await late.json(), { error: "changed" });
  assert.deepEqual(hidden(), ["s0i0b0"]);

  // Save for apply goes through the same check, before anything is rendered.
  const apply = await b.hide(["s0i0b2"], b.loaded.revision, POST, { op: "save" });
  assert.equal(apply.status, 409);
  assert.deepEqual(await apply.json(), { error: "changed" });
  assert.deepEqual(hidden(), ["s0i0b0"]);

  const reloaded = await openTab();
  assert.deepEqual(reloaded.loaded.edits.hidden, ["s0i0b0"]);
  assert.equal((await reloaded.hide(["s0i0b0", "s0i0b2"], reloaded.loaded.revision)).status, 200);
  assert.deepEqual(hidden(), ["s0i0b0", "s0i0b2"]);
});

test("Reset in a tab that missed another tab's save leaves the PDF Apply uses alone", async (t) => {
  const { root } = studio(t);
  const index = path.join(root, "data", "pdf-index.tsv");
  const row = "42\toutput/cv-northwind-traders-edited.pdf\toutput/cv-northwind-traders-edited.html\tletter\t2026-03-01\tcv\n";
  fs.writeFileSync(index, `# report\tpdf\thtml\tformat\tdate\tkind\n${row}`);
  for (const name of ["cv-northwind-traders.pdf", "cv-northwind-traders-edited.pdf"]) fs.writeFileSync(path.join(root, "output", name), "%PDF");
  const reset = (tab) => POST(request("POST", { op: "restore-full-pdf", tab: tab.id, revision: tab.loaded.revision }), context);
  const a = await openTab();
  const b = await openTab();
  await b.hide(["s0i0b2"], b.loaded.revision);

  const refused = await reset(a);
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: "changed" });
  assert.match(fs.readFileSync(index, "utf8"), /cv-northwind-traders-edited\.pdf/);

  assert.deepEqual(await (await reset(await openTab())).json(), { restored: true });
  assert.doesNotMatch(fs.readFileSync(index, "utf8"), /cv-northwind-traders-edited\.pdf/);
});

// Holds the lock Reset waits for, so another tab can save in the middle of it.
async function whileResetWaits(root, start, during) {
  const { withPipelineLock } = await import(pathToFileURL(path.join(REPO_ROOT, "pipeline-lock.mjs")).href);
  let pending;
  await withPipelineLock(path.join(root, "data", "pdf-index.tsv"), async () => {
    pending = start();
    // "busy" means Reset passed its first check and waits for this lock. Until
    // then this probe is refused as "changed", so it never restores anything.
    const probe = () => POST(request("POST", { op: "restore-full-pdf", tab: "probe", revision: "none" }), context).then((r) => r.json());
    const deadline = Date.now() + 4_000;
    while ((await probe()).error !== "busy") assert.ok(Date.now() < deadline, "Reset never reached the index lock");
    await during();
  });
  return pending;
}

function indexedStudio(t) {
  const made = studio(t);
  const index = path.join(made.root, "data", "pdf-index.tsv");
  fs.writeFileSync(index, "# report\tpdf\thtml\tformat\tdate\tkind\n42\toutput/cv-northwind-traders-edited.pdf\toutput/cv-northwind-traders-edited.html\tletter\t2026-03-01\tcv\n");
  for (const name of ["cv-northwind-traders.pdf", "cv-northwind-traders-edited.pdf"]) fs.writeFileSync(path.join(made.root, "output", name), "%PDF");
  return { ...made, usesEdited: () => fs.readFileSync(index, "utf8").includes("-edited.pdf") };
}

test("a save from another tab while Reset waits for the index keeps its edits and its PDF", async (t) => {
  const { root, hidden, usesEdited } = indexedStudio(t);
  const a = await openTab();
  const b = await openTab();
  const reply = await whileResetWaits(root,
    () => POST(request("POST", { op: "restore-full-pdf", tab: a.id, revision: a.loaded.revision }), context),
    async () => assert.equal((await b.hide(["s0i0b2"], b.loaded.revision)).status, 200));
  assert.equal(reply.status, 409);
  assert.deepEqual(await reply.json(), { error: "changed" });
  assert.equal(usesEdited(), true);
  assert.deepEqual(hidden(), ["s0i0b2"]);
});

test("a CV regenerated and edited in another tab while Reset waits keeps its edits and its PDF", async (t) => {
  const { root, html, hidden, usesEdited } = indexedStudio(t);
  const a = await openTab();
  const reply = await whileResetWaits(root,
    () => POST(request("POST", { op: "restore-full-pdf", tab: a.id, revision: a.loaded.revision }), context),
    async () => {
      fs.writeFileSync(html, cvHtml("Rebuilt the order ledger"));
      const b = await openTab();
      assert.equal((await b.hide(["s0i0b2"], b.loaded.revision)).status, 200);
    });
  assert.equal(reply.status, 409);
  assert.deepEqual(await reply.json(), { error: "changed" });
  assert.equal(usesEdited(), true);
  assert.deepEqual(hidden(), ["s0i0b2"]);
});

test("Reset clears the edits, then the PDF, unless another tab saved in between", async (t) => {
  const { hidden, usesEdited } = indexedStudio(t);
  const a = await openTab();
  const { revision } = await (await a.hide(["s0i0b0"], a.loaded.revision)).json();
  const restore = (seen) => POST(request("POST", { op: "restore-full-pdf", tab: a.id, revision: seen }), context);
  const cleared = await (await a.hide([], revision)).json();

  // The other tab puts back exactly what Reset cleared, so the content is the old one again.
  const b = await openTab();
  const again = await (await b.hide(["s0i0b0"], b.loaded.revision)).json();
  assert.equal(again.revision, revision);
  assert.equal((await restore(cleared.revision)).status, 409);
  assert.deepEqual(hidden(), ["s0i0b0"]);
  assert.equal(usesEdited(), true);

  const c = await openTab();
  const last = await (await c.hide([], c.loaded.revision)).json();
  const done = await POST(request("POST", { op: "restore-full-pdf", tab: c.id, revision: last.revision }), context);
  assert.deepEqual(await done.json(), { restored: true });
  assert.deepEqual(hidden(), []);
  assert.equal(usesEdited(), false);
});

test("when two tabs save at the same moment, only one is accepted", async (t) => {
  const { hidden } = studio(t);
  const a = await openTab();
  const b = await openTab();
  const replies = await Promise.all([a.hide(["s0i0b0"], a.loaded.revision), b.hide(["s0i0b2"], b.loaded.revision)]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
  assert.deepEqual(hidden(), replies[0].status === 200 ? ["s0i0b0"] : ["s0i0b2"]);
});

test("one tab keeps saving, with the revision from each reply or without having seen it", async (t) => {
  const { hidden } = studio(t);
  const a = await openTab();
  const first = await a.hide(["s0i0b0"], a.loaded.revision);
  const { revision } = await first.json();
  assert.equal((await a.hide(["s0i0b0", "s0i0b1"], revision)).status, 200);
  // The page-exit save can leave before the last reply arrives, so its revision is older.
  assert.equal((await a.hide(["s0i0b1"], revision)).status, 200);
  assert.deepEqual(hidden(), ["s0i0b1"]);
});

test("a failed PDF export recorded on the edits is not taken for a change", async (t) => {
  const { hidden } = studio(t);
  const a = await openTab();
  await a.hide(["s0i0b0"], a.loaded.revision);
  const b = await openTab();
  recordPdfExport("042", { ok: false, error: "The PDF would be blank." });
  assert.equal((await b.hide(["s0i0b0", "s0i0b2"], b.loaded.revision)).status, 200);
  assert.deepEqual(hidden(), ["s0i0b0", "s0i0b2"]);
});

test("a regenerated CV is still reported as regenerated", async (t) => {
  const { html } = studio(t);
  const a = await openTab();
  fs.writeFileSync(html, cvHtml("Built the invoice ledger"));
  const reply = await a.hide(["s0i0b0"], a.loaded.revision);
  assert.equal(reply.status, 409);
  assert.deepEqual(await reply.json(), { error: "stale" });
  const reopened = await openTab();
  assert.equal((await reopened.hide(["s0i0b0"], reopened.loaded.revision)).status, 200);
});

test("a save without a revision still replaces the stored edits", async (t) => {
  const { hidden } = studio(t);
  const a = await openTab();
  const b = await openTab();
  await a.hide(["s0i0b0"], a.loaded.revision);
  assert.equal((await b.hide(["s0i0b2"], undefined)).status, 200);
  assert.deepEqual(hidden(), ["s0i0b2"]);
});
