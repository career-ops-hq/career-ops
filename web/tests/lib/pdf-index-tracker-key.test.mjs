// attach-pdf.mjs indexes a CV for a tracker row with no report under the key
// `tracker:<#>` in data/pdf-index.tsv. Every web reader of that file keys on a
// report number, so it must skip such a row: never read it as report <#>, which
// is a different counter, and never fail on it.
//
// The readers and the function each goes through:
//   - career-ops.ts (pdfPathStatusForReport, pdfReadyReportNumbers), apply/cover.ts
//     and cv-studio/server.ts: pdfIndexEntriesByReport()
//   - the apply page: indexedPdf() and tailoredResumeText()
//   - documents.ts: discoverDocuments(), then presentDocument() for the title
//   - apply/cv-source.mjs: applyCvSource(), by PDF path
//   - cv-studio/server.ts Reset: restoreFullPdfIndex()

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { parsePdfManifestRows, pdfIndexEntriesByReport, pdfIndexEntryForReport, pdfPathForReport } from "../../src/lib/apply/cv-selection.mjs";
import { indexedPdf, tailoredResumeText } from "../../src/lib/apply-checklist.mjs";
import { applyCvSource } from "../../src/lib/apply/cv-source.mjs";
import { restoreFullPdfIndex } from "../../src/lib/cv-studio/restore-pdf.mjs";
import { presentDocument } from "../../src/lib/document-title.mjs";
import { discoverDocuments } from "../../src/lib/documents.ts";

// Report 2 belongs to tracker row #1; tracker row #2 has no report and an
// attached CV. A reader that read `tracker:2` as report 2 would mix them up.
const GENERATED = "output/cv-jane-doe-002-northwind-2026-06-01.pdf";
const ATTACHED = "output/larkspur-analytics-cv-jane-doe-2026-05-12.pdf";
const REPORT_ROW = `002\t${GENERATED}\toutput/cv-jane-doe-002-northwind-2026-06-01.html\ta4\t2026-06-01\tcv`;
const ATTACHED_ROW = `tracker:2\t${ATTACHED}\t\t\t2026-05-12\tcv`;
const HEADER = "# report\tpdf\thtml\tformat\tdate\tkind - written by generate-pdf.mjs, do not edit";
// Both orders: some readers keep the first row for a report, others the last.
const INDEXES = {
  "attached row last": [HEADER, REPORT_ROW, ATTACHED_ROW, ""].join("\n"),
  "attached row first": [HEADER, ATTACHED_ROW, REPORT_ROW, ""].join("\n"),
};
const APPLICATIONS = [
  { n: "1", company: "Northwind Grocers", role: "Data Analyst", report: "[2](../reports/002-northwind-grocers-2026-06-01.md)" },
  { n: "2", company: "Larkspur Analytics", role: "Analytics Engineer", report: "—" },
];

function workspace(index) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-tracker-key-"));
  fs.mkdirSync(path.join(root, "output"));
  fs.mkdirSync(path.join(root, "data"));
  for (const rel of [GENERATED, ATTACHED, GENERATED.replace(/\.pdf$/, ".html")]) {
    fs.writeFileSync(path.join(root, rel), rel.endsWith(".pdf") ? "%PDF-1.4\n" : "<p>generated</p>");
  }
  fs.writeFileSync(path.join(root, "data", "pdf-index.tsv"), index);
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

for (const [order, index] of Object.entries(INDEXES)) {
  test(`report lookups skip a tracker:<#> row (${order})`, () => {
    const rows = parsePdfManifestRows(index);
    assert.deepEqual(rows.map((row) => row.reportId).sort(), ["002", "tracker:2"]);
    assert.equal(rows.find((row) => row.reportId === "tracker:2").kind, "cv");

    const entries = pdfIndexEntriesByReport(index, "cv");
    assert.deepEqual([...entries.keys()], [2]);
    assert.equal(entries.get(2).path, GENERATED);
    assert.equal(pdfPathForReport(index, 2), GENERATED);
    assert.equal(pdfIndexEntryForReport(index, 2, "cover").found, false);
  });

  test(`the apply page finds report 2's own CV, not the attached one (${order})`, () => {
    const { root, cleanup } = workspace(index);
    try {
      const hit = indexedPdf(index, 2, "cv", root, (abs) => fs.existsSync(abs));
      assert.equal(hit?.relativePath, GENERATED);
      // By PDF path, the attached row is found and its empty html column is not
      // read as a path: there is no tailored HTML to read.
      assert.equal(tailoredResumeText(index, ATTACHED, root, (abs) => fs.readFileSync(abs, "utf8")), null);
      assert.equal(tailoredResumeText(index, GENERATED, root, (abs) => fs.readFileSync(abs, "utf8")), "<p>generated</p>");
    } finally {
      cleanup();
    }
  });

  test(`the documents list shows an attached CV without naming report 2's application (${order})`, () => {
    const { root, cleanup } = workspace(index);
    try {
      const docs = discoverDocuments({
        outputDir: path.join(root, "output"),
        manifestPath: path.join(root, "data", "pdf-index.tsv"),
        workspaceRoot: root,
        isRegularContainedFile: (abs) => fs.statSync(abs).isFile(),
      });
      const attached = docs.find((doc) => doc.filename === path.basename(ATTACHED));
      assert.equal(attached?.kind, "cv");
      assert.equal(attached?.reportId, "tracker:2");
      const shown = presentDocument(attached, APPLICATIONS);
      assert.equal(shown.company, "");
      assert.equal(shown.title, "Tailored CV");
      const generated = presentDocument(docs.find((doc) => doc.filename === path.basename(GENERATED)), APPLICATIONS);
      assert.equal(generated.company, "Northwind Grocers");
    } finally {
      cleanup();
    }
  });

  test(`the apply planner reads an attached CV as itself (${order})`, () => {
    const { root, cleanup } = workspace(index);
    try {
      assert.equal(applyCvSource(root, ATTACHED), ATTACHED);
      assert.equal(applyCvSource(root, GENERATED), GENERATED.replace(/\.pdf$/, ".html"));
    } finally {
      cleanup();
    }
  });

  test(`CV Studio's Reset leaves a tracker:<#> row alone (${order})`, () => {
    const edited = index.replace(GENERATED, GENERATED.replace(/\.pdf$/, "-edited.pdf"));
    const result = restoreFullPdfIndex(edited, "2", () => true);
    assert.equal(result.restored, true);
    assert.equal(result.pdfRel, GENERATED);
    assert.ok(result.text.includes(ATTACHED_ROW));
    // Reset for report 2 never touches the row of tracker #2, even when that
    // row names an -edited PDF.
    const attachedEdited = index.replace(ATTACHED, ATTACHED.replace(/\.pdf$/, "-edited.pdf"));
    assert.equal(restoreFullPdfIndex(attachedEdited, "2", () => true).restored, false);
  });
}
