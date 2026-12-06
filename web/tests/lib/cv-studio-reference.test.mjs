// The CV Studio reference panel's job description (#7409): which archived text
// is shown, and that the Studio credits an archive exactly as the core's
// check-jd-archive.mjs does. All data is fictional.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";
import { CAPTURE_TEXT_LIMIT, REFERENCE_TABS, isInlineCapture, pickJobDescription, referenceTabForKey } from "../../src/lib/cv-studio/reference.mjs";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const core = await import(pathToFileURL(path.join(REPO_ROOT, "check-jd-archive.mjs")).href);
const archive = {
  extractStrippedJdSection: core.extractStrippedJdSection,
  hasEmbeddedJdArchive: core.hasEmbeddedJdArchive,
  detectJdSectionMarker: core.detectJdSectionMarker,
};
const { loadStudioReference } = await import("../../src/lib/cv-studio/server.ts");

const POSTING = "Northwind Traders is hiring an analyst for a fictional ledger team.\n\nWhat you will do\n- Keep the fictional ledger balanced.\n- <script>alert(1)</script> stays text.";
const report = (jdSection = "") => `# Evaluation: Northwind Traders -- Analyst\n\n**Score:** 4.1/5\n\n## A) Role Summary\n\nA fictional analyst role.\n${jdSection}\n## Machine Summary\n\nscore: 4.1\n`;

test("an archived report section is the job description, verbatim and in order", () => {
  const jd = pickJobDescription({ reportText: report(`\n## Job Description (archived verbatim)\n\n${POSTING}\n`), archive, capture: null });
  assert.equal(jd.kind, "text");
  assert.equal(jd.source, "report");
  assert.equal(jd.text, POSTING);
});

test("the report section wins over a jds/ capture", () => {
  const jd = pickJobDescription({ reportText: report(`\n## Job Description (archived verbatim)\n\n${POSTING}\n`), archive, capture: { file: "042-northwind-traders.md", ext: ".md", text: "capture text" } });
  assert.equal(jd.source, "report");
});

test("without an archived section, a text capture is the job description", () => {
  const jd = pickJobDescription({ reportText: report(), archive, capture: { file: "042-northwind-traders.md", ext: ".md", text: "\nCaptured posting.\n" } });
  assert.deepEqual(jd, { kind: "text", source: "capture", file: "042-northwind-traders.md", text: "Captured posting." });
});

test("a placeholder or a sign-in wall is not shown as the posting", () => {
  const placeholder = pickJobDescription({ reportText: report("\n## Job Description (archived verbatim)\n\n<!-- paste JD here -->\n"), archive, capture: null });
  assert.deepEqual(placeholder, { kind: "missing", reason: "none" });
  const wall = pickJobDescription({ reportText: report("\n## Job Description (archived verbatim)\n\nSign in to view this job · Join LinkedIn to see who you know at Northwind Traders.\n"), archive, capture: null });
  assert.equal(wall.kind, "missing");
  assert.equal(wall.reason, "not-verbatim");
  assert.match(wall.detail, /sign-in/);
});

test("the Studio credits the same sections check-jd-archive.mjs credits", () => {
  const sections = [
    `\n## Job Description (archived verbatim)\n\n${POSTING}\n`,
    "\n## Job Description (archived verbatim)\n\nTBD\n",
    "\n## Job Description (paraphrase, not verbatim)\n\nTitle: Analyst. Owns the fictional ledger and reports to the controller.\n",
    "\n## Job Description\n\nWe are looking for a fictional analyst to join our growing ledger team.\n",
    "",
  ];
  for (const section of sections) {
    const text = report(section);
    assert.equal(pickJobDescription({ reportText: text, archive, capture: null }).kind === "text", core.hasEmbeddedJdArchive(text), section);
  }
});

test("a capture that is not text, and a missing report, say so", () => {
  assert.deepEqual(pickJobDescription({ reportText: report(), archive, capture: { file: "042-2026-03-01_northwind.pdf", ext: ".pdf", text: null } }), { kind: "missing", reason: "capture-not-text", file: "042-2026-03-01_northwind.pdf" });
  assert.deepEqual(pickJobDescription({ reportText: null, archive, capture: null }), { kind: "missing", reason: "no-report" });
});

test("only small .md and .txt captures are inlined", () => {
  assert.equal(isInlineCapture(".md", 10), true);
  assert.equal(isInlineCapture(".TXT", 10), true);
  assert.equal(isInlineCapture(".pdf", 10), false);
  assert.equal(isInlineCapture(".html", 10), false);
  assert.equal(isInlineCapture(".md", CAPTURE_TEXT_LIMIT + 1), false);
});

test("arrow keys wrap through the reference tabs and Home/End jump", () => {
  assert.deepEqual(REFERENCE_TABS, ["preview", "jd", "report"]);
  assert.equal(referenceTabForKey("preview", "ArrowRight"), "jd");
  assert.equal(referenceTabForKey("report", "ArrowRight"), "preview");
  assert.equal(referenceTabForKey("preview", "ArrowLeft"), "report");
  assert.equal(referenceTabForKey("jd", "Home"), "preview");
  assert.equal(referenceTabForKey("jd", "End"), "report");
  assert.equal(referenceTabForKey("jd", "Enter"), null);
  assert.equal(referenceTabForKey("unknown", "ArrowRight"), null);
});

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cv-studio-reference-"));
  for (const dir of ["reports", "jds", "output"]) fs.mkdirSync(path.join(root, dir));
  const env = { CAREER_OPS_ROOT: root, CAREER_OPS_CODE_ROOT: REPO_ROOT };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  return {
    root,
    cleanup() {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test("the server reads the report's archived section, and leaves files untouched", async () => {
  const { root, cleanup } = workspace();
  try {
    const file = path.join(root, "reports", "042-northwind-traders-2026-03-01.md");
    const text = report(`\n## Job Description (archived verbatim)\n\n${POSTING}\n`);
    fs.writeFileSync(file, text);
    const loaded = await loadStudioReference("42");
    assert.ok(!("error" in loaded));
    assert.equal(loaded.reportText, text);
    assert.deepEqual(loaded.jd, { kind: "text", source: "report", text: POSTING });
    assert.equal(fs.readFileSync(file, "utf8"), text);
    assert.deepEqual(fs.readdirSync(root).sort(), ["jds", "output", "reports"]);
  } finally {
    cleanup();
  }
});

test("the server falls back to this report's jds/ text capture, never another company's", async () => {
  const { root, cleanup } = workspace();
  try {
    fs.writeFileSync(path.join(root, "reports", "042-northwind-traders-2026-03-01.md"), report());
    fs.writeFileSync(path.join(root, "jds", "042-contoso-analyst.md"), "Another company's posting.\n");
    let loaded = await loadStudioReference("42");
    assert.deepEqual(loaded.jd, { kind: "missing", reason: "none" });
    fs.writeFileSync(path.join(root, "jds", "042-northwind-traders-analyst.md"), "Northwind capture.\n");
    loaded = await loadStudioReference("42");
    assert.deepEqual(loaded.jd, { kind: "text", source: "capture", file: "042-northwind-traders-analyst.md", text: "Northwind capture." });
  } finally {
    cleanup();
  }
});

test("the server does not read a capture that is a link or too large", async () => {
  const { root, cleanup } = workspace();
  try {
    fs.writeFileSync(path.join(root, "reports", "042-northwind-traders-2026-03-01.md"), report());
    fs.writeFileSync(path.join(root, "jds", "posting.md"), "Linked posting.\n");
    let linked = true;
    try {
      fs.symlinkSync(path.join(root, "jds", "posting.md"), path.join(root, "jds", "042-northwind-traders-linked.md"));
    } catch (err) {
      // Windows without the symlink privilege: the size case below still runs.
      if (err.code !== "EPERM") throw err;
      linked = false;
    }
    let loaded;
    if (linked) {
      loaded = await loadStudioReference("42");
      assert.deepEqual(loaded.jd, { kind: "missing", reason: "capture-not-text", file: "042-northwind-traders-linked.md" });
      fs.rmSync(path.join(root, "jds", "042-northwind-traders-linked.md"));
    }
    fs.writeFileSync(path.join(root, "jds", "042-northwind-traders-big.md"), "x".repeat(CAPTURE_TEXT_LIMIT + 1));
    loaded = await loadStudioReference("42");
    assert.deepEqual(loaded.jd, { kind: "missing", reason: "capture-not-text", file: "042-northwind-traders-big.md" });
  } finally {
    cleanup();
  }
});

test("a capture that cannot be read is an error, not an unsupported format", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
  const { root, cleanup } = workspace();
  const capture = path.join(root, "jds", "042-northwind-traders-locked.md");
  try {
    fs.writeFileSync(path.join(root, "reports", "042-northwind-traders-2026-03-01.md"), report());
    fs.writeFileSync(capture, "Locked capture.\n");
    fs.chmodSync(capture, 0o000);
    assert.deepEqual(await loadStudioReference("42"), { error: true });
  } finally {
    fs.chmodSync(capture, 0o600);
    cleanup();
  }
});

test("the server names a PDF capture without reading it, and answers a missing report", async () => {
  const { root, cleanup } = workspace();
  try {
    fs.writeFileSync(path.join(root, "reports", "042-northwind-traders-2026-03-01.md"), report());
    fs.writeFileSync(path.join(root, "jds", "042-2026-03-01_northwind-traders_analyst_0123456789abcdef.pdf"), "%PDF");
    const loaded = await loadStudioReference("42");
    assert.deepEqual(loaded.jd, { kind: "missing", reason: "capture-not-text", file: "042-2026-03-01_northwind-traders_analyst_0123456789abcdef.pdf" });
    assert.deepEqual(await loadStudioReference("99"), { reportText: null, jd: { kind: "missing", reason: "no-report" } });
    assert.deepEqual(await loadStudioReference("../42"), { reportText: null, jd: { kind: "missing", reason: "no-report" } });
  } finally {
    cleanup();
  }
});
