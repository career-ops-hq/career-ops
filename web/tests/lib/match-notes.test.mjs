import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { register } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "../helpers/web-ts-alias-loader.mjs";
import { cvMatchRequirements, formatNote, matchRevision, noteFileName, noteText, notesDir, readMatchNotes, requirementAtLine, tableRequirements } from "../../src/lib/match-notes.mjs";

const adapter = `data:text/javascript,${encodeURIComponent('export const NextResponse = { json: (body, init) => Response.json(body, init) };')}`;
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return { url: ${JSON.stringify(adapter)}, shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);
const { POST } = await import("../../src/app/api/match-notes/route.ts");

const codeRoot = fileURLToPath(new URL("../../..", import.meta.url));
const fixtureScript = fileURLToPath(new URL("../fixtures/match-notes.mjs", import.meta.url));
const REPORT = "031-fixture-notes-co-2026-10-20.md";
const KUBERNETES = "Kubernetes: operating prod clusters";

function fixture(t) {
  const root = execFileSync(process.execPath, [fixtureScript], { encoding: "utf8" }).trim();
  const saved = Object.fromEntries(["CAREER_OPS_ROOT", "CAREER_OPS_TRACKER", "CAREER_OPS_DOCUMENTS_DIR"].map((key) => [key, process.env[key]]));
  delete process.env.CAREER_OPS_TRACKER;
  delete process.env.CAREER_OPS_DOCUMENTS_DIR;
  process.env.CAREER_OPS_ROOT = root;
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}
const revisionOf = (root, report = REPORT) => matchRevision(report, cvMatchRequirements(fs.readFileSync(path.join(root, "reports", report), "utf8")));
const post = async (body) => {
  const res = await POST(new Request("http://127.0.0.1/api/match-notes", { method: "POST", body: JSON.stringify(body) }));
  return { status: res.status, ...(await res.json()) };
};

test("requirements come from the first table of the CV Match block", (t) => {
  const root = fixture(t);
  const rows = cvMatchRequirements(fs.readFileSync(path.join(root, "reports", REPORT), "utf8"));
  assert.deepEqual(rows, [
    { requirement: KUBERNETES, match: "❌ Missing" },
    { requirement: "[Terraform](https://example.com/tf) | Pulumi", match: "⚠️ Partial" },
  ]);
  assert.deepEqual(cvMatchRequirements("# No blocks"), []);
});

test("a table with translated headers still gives its first column, by row and by line", () => {
  const table = "| Anforderung | Nachweis |\n|---|---|\n| Teamleitung | Fiktiv |";
  assert.deepEqual(tableRequirements(table), [{ requirement: "Teamleitung", match: "" }]);
  assert.deepEqual([1, 2, 3, 4].map((line) => requirementAtLine(table, line)), ["", "", "Teamleitung", ""]);
  // Two rows with one requirement share a note, so only the first offers it.
  const twice = "| Requirement | Match |\n|---|---|\n| **Lead** | Missing |\n| Lead | Partial |";
  assert.deepEqual([3, 4].map((line) => requirementAtLine(twice, line)), ["Lead", ""]);
});

test("each report and requirement has its own readable file name", () => {
  const name = noteFileName(REPORT, KUBERNETES);
  assert.match(name, /^031-kubernetes-operating-prod-clusters-[0-9a-f]{10}\.md$/);
  assert.equal(noteFileName(REPORT, KUBERNETES), name);
  assert.notEqual(noteFileName("032-fixture-notes-co-2026-11-20.md", KUBERNETES), name);
  assert.match(noteFileName(REPORT, "../../etc/passwd"), /^031-etc-passwd-[0-9a-f]{10}\.md$/);
  assert.match(noteFileName(REPORT, "Führung 管理"), /^031-f[a-z-]*-[0-9a-f]{10}\.md$/);
  assert.match(noteFileName(REPORT, "管理"), /^031-[0-9a-f]{10}\.md$/);
});

test("the user's text survives the header, whatever it contains", () => {
  const about = { report: REPORT, company: 'A "quoted": Co', role: "", requirement: "Lead: people", match: "", date: "2026-12-28" };
  for (const text of ["plain", "---\nrule\n---", "two\n\nparagraphs: yes"]) assert.equal(noteText(formatNote(about, text)), text);
  assert.equal(noteText("written by hand"), "written by hand");
});

test("the route saves, edits and deletes one note, and intake lists it", async (t) => {
  const root = fixture(t);
  const file = path.join(notesDir(root), noteFileName(REPORT, KUBERNETES));
  const cv = fs.readFileSync(path.join(root, "cv.md"), "utf8");
  const revision = revisionOf(root);
  const send = (text, before, requirement = KUBERNETES) => post({ id: "7", requirement, revision, text, before });

  assert.equal((await send("Ran two clusters.", "")).status, 200);
  const content = fs.readFileSync(file, "utf8");
  for (const part of [`report: "reports/${REPORT}"`, 'company: "Fixture Notes Co"', 'role: "Platform Engineer"', `requirement: "${KUBERNETES}"`, 'match: "❌ Missing"', "Ran two clusters."]) assert.ok(content.includes(part), part);

  const env = { ...process.env, CAREER_OPS_INTAKE_STATE: path.join(root, "data/intake-state.json") };
  const intake = () => JSON.parse(execFileSync(process.execPath, [path.join(codeRoot, "intake.mjs")], { encoding: "utf8", env }));
  const source = intake().sources.find((s) => s.path === `notes/${path.basename(file)}`);
  assert.equal(source?.status, "new");

  // A tab that last saw no note cannot replace this one.
  const stale = await send("Other tab.", "");
  assert.equal(stale.status, 409);
  assert.equal(fs.readFileSync(file, "utf8"), content);

  assert.equal((await send("Ran three clusters.", "Ran two clusters.")).text, "Ran three clusters.");
  assert.equal((await send("The whole role.", "", "")).status, 200);
  const { texts, unreadable } = readMatchNotes(root, REPORT, [{ requirement: KUBERNETES, match: "" }, { requirement: "constructor", match: "" }]);
  assert.deepEqual({ ...texts }, { "": "The whole role.", [KUBERNETES]: "Ran three clusters." });
  assert.equal(texts.constructor, undefined);
  assert.deepEqual(unreadable, []);
  assert.equal((await send("", "Ran three clusters.")).status, 200);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.readFileSync(path.join(root, "cv.md"), "utf8"), cv);
});

test("a note for the old report is refused after a re-score", async (t) => {
  const root = fixture(t);
  const next = "032-fixture-notes-co-2026-11-20.md";
  const revision = revisionOf(root);
  fs.copyFileSync(path.join(root, "reports", REPORT), path.join(root, "reports", next));
  const tracker = path.join(root, "data/applications.md");
  fs.writeFileSync(tracker, fs.readFileSync(tracker, "utf8").replace(`[31](reports/${REPORT})`, `[32](reports/${next})`));
  for (const requirement of ["", KUBERNETES]) {
    assert.equal((await post({ id: "7", requirement, revision, text: "For the old one.", before: "" })).status, 409);
  }
  assert.equal(fs.existsSync(path.join(root, "documents")), false);
  assert.equal((await post({ id: "7", requirement: "", revision: revisionOf(root, next), text: "x", before: "" })).status, 200);
  // Answers saved into the report leave the CV Match rows, and so the notes, alone.
  fs.appendFileSync(path.join(root, "reports", next), "\n## H) Application Answers\n\nFictional.\n");
  assert.equal((await post({ id: "7", requirement: KUBERNETES, revision: revisionOf(root, next), text: "x", before: "" })).status, 200);
});

test("a relative documents folder starts at the checkout, like intake", () => {
  assert.equal(notesDir("/data", { CAREER_OPS_CODE_ROOT: codeRoot, CAREER_OPS_DOCUMENTS_DIR: "my-docs" }), path.join(codeRoot, "my-docs/notes"));
  assert.equal(notesDir("/data", { CAREER_OPS_CODE_ROOT: codeRoot, CAREER_OPS_DOCUMENTS_DIR: path.resolve("/elsewhere") }), path.resolve("/elsewhere/notes"));
});

test("the route refuses what it cannot place", async (t) => {
  const root = fixture(t);
  const revision = revisionOf(root);
  assert.equal((await post({ id: "7", requirement: "Not in the report", revision, text: "x", before: "" })).status, 409);
  assert.equal((await post({ id: "999", requirement: "", revision, text: "x", before: "" })).status, 404);
  assert.equal((await post({ id: 7, requirement: "", revision, text: "x", before: "" })).status, 400);
  assert.equal((await post({ id: "7", requirement: "", revision, text: "x".repeat(4001), before: "" })).status, 413);
  assert.equal(fs.existsSync(path.join(root, "documents")), false);
});

test("a note that cannot be read is reported and never overwritten", async (t) => {
  const root = fixture(t);
  const file = path.join(notesDir(root), noteFileName(REPORT, KUBERNETES));
  fs.mkdirSync(file, { recursive: true });
  t.mock.method(console, "error", () => {});
  assert.deepEqual(readMatchNotes(root, REPORT, [{ requirement: KUBERNETES, match: "" }]).unreadable, [KUBERNETES]);
  assert.equal((await post({ id: "7", requirement: KUBERNETES, revision: revisionOf(root), text: "x", before: "" })).status, 500);
  assert.ok(fs.statSync(file).isDirectory());
});
