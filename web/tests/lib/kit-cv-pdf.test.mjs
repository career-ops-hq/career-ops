// kit-cv-pdf.mjs renders an application kit's tailored CV the way a Pipeline
// PDF is rendered (#8918): the real build-cv-html.mjs and CV checks build the
// HTML, and generate-pdf.mjs runs with a strict page budget. generate-pdf.mjs
// itself is a fake child process here, so no Chromium is needed.
//
// Run:  node --test tests/lib/kit-cv-pdf.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { StringDecoder } from "node:string_decoder";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KIT_PDF_REL_RE, UNREADABLE_KIT_CV, candidateSlugFromProfile, kitCvPdfPaths, renderKitCvPdf, stashKitPdf } from "../../src/lib/kit-cv-pdf.mjs";

const CORE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const KIT_CV = `# Jane Doe

**Location:** Example City, EX
**Email:** jane@example.com

## Professional Summary

Analyst who ships the weekly report.

## Work Experience

### Globex -- Remote

**Analyst**
2020 - 2024

- Shipped the weekly report

### Initech -- Remote

**Associate**
2016 - 2019

- Filed the numbers
`;

function fakeStream() {
  const stream = new EventEmitter();
  let decoder = null;
  stream.setEncoding = (enc) => { decoder = new StringDecoder(enc); };
  stream.push = (buf) => { stream.emit("data", decoder ? decoder.write(buf) : buf); };
  return stream;
}

// A fake generate-pdf.mjs: prints `stderr`, writes each file in `writes`, then
// exits with `exitCode`. Records every argv it was given.
function fakeSpawn({ stderr = "", exitCode = 0, writes = [] } = {}) {
  const calls = [];
  const envs = [];
  const spawnFn = (execPath, args, opts) => {
    calls.push(args);
    envs.push(opts?.env);
    const child = new EventEmitter();
    child.stdout = fakeStream();
    child.stderr = fakeStream();
    queueMicrotask(() => {
      if (stderr) child.stderr.push(Buffer.from(stderr));
      for (const file of writes) {
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, "%PDF-fake");
      }
      child.emit("close", exitCode);
    });
    return child;
  };
  return { spawnFn, calls, envs };
}

function workspace() {
  const dir = mkdtempSync(path.join(tmpdir(), "kit-cv-pdf-"));
  writeFileSync(path.join(dir, "cv.md"), KIT_CV);
  mkdirSync(path.join(dir, "config"), { recursive: true });
  writeFileSync(path.join(dir, "config", "profile.yml"), "candidate:\n  full_name: Jane Doe\ncv:\n  max_pages: 1\n");
  const paths = kitCvPdfPaths({ dataRoot: dir, kitId: "2026-12-11t20-00-00-000z-globex", candidateSlug: "jane-doe" });
  return { dir, paths };
}

function render(dir, paths, spawnFn, markdown = KIT_CV) {
  return renderKitCvPdf({
    markdown,
    coreRoot: CORE,
    dataRoot: dir,
    format: "letter",
    paths,
    spawnFn,
    execPath: process.execPath,
  });
}

test("an over-budget kit CV is refused with the generator's own error, and output/ is left empty", async () => {
  const { dir, paths } = workspace();
  try {
    const draft = paths.finalPdf.replace(/\.pdf$/, ".overflow.pdf");
    const { spawnFn, calls } = fakeSpawn({
      exitCode: 1,
      writes: [draft],
      // What generate-pdf.mjs prints for a strict overflow: the draft is named
      // inside the error line, not on an "Overflow draft:" warning.
      stderr: [
        "⚠️  An advisory printed before the failure.",
        `❌ PDF generation failed: CV is 2 pages; the allowed maximum is 1 page. Trim lower-priority bullets, older roles, secondary projects, or the competencies strip, then regenerate. (strict page budget: --strict-pages or cv.strict_pages) Rejected draft: ${draft} (nothing was written to the output path).`,
      ].join("\n"),
    });

    const result = await render(dir, paths, spawnFn);

    assert.equal(result.ok, false);
    assert.match(result.error, /^❌ PDF generation failed: CV is 2 pages; the allowed maximum is 1 page\./);
    assert.doesNotMatch(result.error, /advisory/);
    assert.doesNotMatch(result.error, /Rejected draft|overflow\.pdf/, "the error names no file that was removed");
    assert.match(result.error, /No PDF was written\.$/);
    assert.deepEqual(readdirSync(path.dirname(paths.finalPdf)), [], "no PDF and no overflow draft is left behind");
    assert.equal(existsSync(paths.html), false, "the scratch HTML is removed");

    // The page budget is strict, and no report is named or inferred: a kit has
    // none, and a report number would repoint data/pdf-index.tsv at this file.
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes("--strict-pages"));
    assert.ok(calls[0].includes("--no-report-inference"), "no report number is taken from the file name");
    assert.ok(calls[0].includes("--no-upload-copy"), "cv.upload_copy writes no copy the rollback would miss");
    assert.ok(!calls[0].some((a) => a.startsWith("--report")));
    assert.ok(calls[0].includes(paths.finalPdf));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a kit CV within budget renders to the kit's PDF path, with the renderer's advisories as warnings", async () => {
  const { dir, paths } = workspace();
  try {
    const { spawnFn } = fakeSpawn({ writes: [paths.finalPdf], stderr: "⚠️  Fact check: one advisory." });

    const result = await render(dir, paths, spawnFn);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.pdf, paths.finalPdf);
    assert.ok(existsSync(paths.finalPdf));
    assert.ok(result.warnings.includes("⚠️  Fact check: one advisory."));
    assert.equal(existsSync(paths.html), false, "the scratch HTML is removed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a kit CV the parser cannot read is refused before anything is rendered", async () => {
  const { dir, paths } = workspace();
  try {
    const { spawnFn, calls } = fakeSpawn({ writes: [paths.finalPdf] });

    const result = await render(dir, paths, spawnFn, "Just a paragraph, no headings.");

    assert.equal(result.ok, false);
    assert.ok(result.error.startsWith(UNREADABLE_KIT_CV));
    assert.match(result.error, /no `# Name` heading/);
    assert.equal(calls.length, 0);
    assert.equal(existsSync(paths.finalPdf), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const KIT = "2026-12-11t20-00-00-000z-globex";

test("kitCvPdfPaths keeps one PDF per kit, in output/kits/, and refuses an id that could leave output/", () => {
  const paths = kitCvPdfPaths({ dataRoot: "/data", kitId: KIT, candidateSlug: "jane-doe" });
  assert.equal(paths.finalPdf, path.join("/data", "output", "kits", `cv-jane-doe-kit-${KIT}.pdf`));
  assert.ok(KIT_PDF_REL_RE.test(`output/kits/cv-jane-doe-kit-${KIT}.pdf`));
  // The backup sits beside the PDF (one filesystem, so restore is a rename)
  // under a name the Open PDF path check refuses.
  assert.equal(path.dirname(paths.backup), path.dirname(paths.finalPdf));
  assert.ok(!KIT_PDF_REL_RE.test(`output/kits/${path.basename(paths.backup)}`));
  assert.throws(() => kitCvPdfPaths({ dataRoot: "/data", kitId: "../../etc", candidateSlug: "x" }), /Invalid application kit id/);
});

test("kitCvPdfPaths reuses the kit's recorded PDF, so a new profile name does not leave a second file", () => {
  const recorded = `output/kits/cv-jane-doe-kit-${KIT}.pdf`;
  const paths = kitCvPdfPaths({ dataRoot: "/data", kitId: KIT, candidateSlug: "jane-smith", recorded });
  assert.equal(paths.finalPdf, path.join("/data", "output", "kits", `cv-jane-doe-kit-${KIT}.pdf`));
  // A record that is not this kit's PDF is not trusted as a path.
  for (const other of [
    "output/kits/cv-jane-doe-kit-2026-01-01t00-00-00-000z-initech.pdf",
    `output/cv-jane-doe-kit-${KIT}.pdf`,
    `output/kits/../cv-jane-doe-kit-${KIT}.pdf`,
    42,
  ]) {
    const p = kitCvPdfPaths({ dataRoot: "/data", kitId: KIT, candidateSlug: "jane-smith", recorded: other });
    assert.equal(p.finalPdf, path.join("/data", "output", "kits", `cv-jane-smith-kit-${KIT}.pdf`), String(other));
  }
});

test("stashKitPdf restores the previous PDF when the new one cannot be published", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kit-stash-"));
  try {
    const { finalPdf, backup } = kitCvPdfPaths({ dataRoot: dir, kitId: KIT, candidateSlug: "jane-doe" });
    mkdirSync(path.dirname(finalPdf), { recursive: true });
    writeFileSync(finalPdf, "old");

    const stash = stashKitPdf(finalPdf, backup);
    writeFileSync(finalPdf, "new");
    stash.restore();
    assert.equal(readFileSync(finalPdf, "utf8"), "old");
    assert.equal(existsSync(backup), false);

    const kept = stashKitPdf(finalPdf, backup);
    writeFileSync(finalPdf, "newer");
    kept.discard();
    assert.equal(readFileSync(finalPdf, "utf8"), "newer");
    assert.equal(existsSync(backup), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stashKitPdf removes a first render that cannot be published", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kit-stash-"));
  try {
    const { finalPdf, backup } = kitCvPdfPaths({ dataRoot: dir, kitId: KIT, candidateSlug: "jane-doe" });
    const stash = stashKitPdf(finalPdf, backup);
    mkdirSync(path.dirname(finalPdf), { recursive: true });
    writeFileSync(finalPdf, "new");
    stash.restore();
    assert.equal(existsSync(finalPdf), false, "no file is left that Open PDF cannot reach");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the renderer gets the profile resolved against the data root, not the checkout", async () => {
  const { dir, paths } = workspace();
  const prior = process.env.CAREER_OPS_PROFILE;
  process.env.CAREER_OPS_PROFILE = "config/profile.yml";
  try {
    const { spawnFn, envs } = fakeSpawn({ writes: [paths.finalPdf] });
    const result = await render(dir, paths, spawnFn);
    assert.equal(result.ok, true, result.error);
    assert.equal(envs[0].CAREER_OPS_PROFILE, path.join(dir, "config", "profile.yml"));
    assert.equal(envs[0].CAREER_OPS_ROOT, dir);
  } finally {
    if (prior === undefined) delete process.env.CAREER_OPS_PROFILE;
    else process.env.CAREER_OPS_PROFILE = prior;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("candidateSlugFromProfile reads a BOM-prefixed profile", () => {
  assert.equal(candidateSlugFromProfile("\uFEFFcandidate:\n  full_name: Jane Doe\n"), "jane-doe");
  assert.equal(candidateSlugFromProfile("\uFEFFcandidate:\r\n  full_name: Jane Doe\r\n"), "jane-doe");
});

test("candidateSlugFromProfile treats an empty or comment-only profile as no name", () => {
  for (const text of ["", "\uFEFF", "# just comments\n", "\uFEFF# comment\n\n"]) {
    assert.equal(candidateSlugFromProfile(text), "candidate", JSON.stringify(text));
  }
  assert.equal(candidateSlugFromProfile("candidate:\n  email: x@example.com\n"), "candidate");
  assert.equal(candidateSlugFromProfile("candidate:\n  full_name: \"!!!\"\n"), "candidate");
});

test("candidateSlugFromProfile still rejects malformed YAML", () => {
  assert.throws(() => candidateSlugFromProfile("candidate: [unclosed\n"));
});
