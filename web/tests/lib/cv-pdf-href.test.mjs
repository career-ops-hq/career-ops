import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cvPdfSelectors, pdfDownloadHref, pdfRevealHref, pdfViewHref } from "../../src/lib/cv-pdf-query.mjs";

// The report page once sent its tracker row number as n, so a re-evaluated role
// opened its outdated CV. Read back with the server's own query reader.
for (const [label, reportNum, n] of [
  ["the report number and the company", 4, "4"],
  ["only the company when the report has no number", null, ""],
]) {
  test(`the view link carries ${label}`, () => {
    const { pathname, searchParams } = new URL(pdfViewHref(reportNum, "Acme & Co"), "http://localhost");
    assert.equal(pathname, "/api/cv-pdf");
    assert.deepEqual(cvPdfSelectors(searchParams), { n, company: "Acme & Co", application: "", kind: "cv" });
  });
}

test("download keeps the view query and adds download=1", () => {
  assert.equal(
    pdfDownloadHref("/api/cv-pdf?n=12&company=Acme"),
    "/api/cv-pdf?n=12&company=Acme&download=1",
  );
  assert.equal(
    pdfDownloadHref("/api/cv-pdf?n=12&kind=cover"),
    "/api/cv-pdf?n=12&kind=cover&download=1",
  );
});

test("reveal keeps the view query on the reveal route", () => {
  assert.equal(
    pdfRevealHref("/api/cv-pdf?n=12&company=Northwind&kind=cover"),
    "/api/cv-reveal?n=12&company=Northwind&kind=cover",
  );
});

test("the report, the studio, and the checklist keep the view link and add download and reveal", () => {
  const root = new URL("../../src/", import.meta.url);
  const pdf = readFileSync(new URL("./components/generate-pdf-button.tsx", root), "utf8");
  const studio = readFileSync(new URL("./components/cv-studio/cv-studio.tsx", root), "utf8");
  const checklist = readFileSync(new URL("./components/apply-checklist.tsx", root), "utf8");
  const actions = readFileSync(new URL("./components/cv-pdf-file-actions.tsx", root), "utf8");
  for (const src of [pdf, studio, checklist]) assert.match(src, /CvPdfFileActions/);
  assert.match(actions, /Download PDF/);
  assert.match(actions, /Show in Finder/);
  assert.match(actions, /title="Reveal the file"/);
  assert.match(actions, /pdfDownloadHref\(viewHref\)/);
  assert.match(pdf, /View tailored CV/);
  assert.match(studio, /Open \{save\.pdf\}/);
  assert.match(checklist, /href=\{file\.downloadHref\}/);
  assert.match(checklist, />\s*View\s*</);
});
