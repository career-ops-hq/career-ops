import { test } from "node:test";
import assert from "node:assert/strict";
import { TAILORED_CV_MISSING, tailoredCvOnDisk } from "../../src/lib/tailored-cv-ready.mjs";

test("an indexed file is ready even when the name list is empty", () => {
  assert.equal(tailoredCvOnDisk({ indexStatus: "found", filenames: [], company: "Sundial Pharmacy" }), true);
});

test("a cv file whose name matches the company is ready", () => {
  assert.equal(
    tailoredCvOnDisk({
      filenames: ["notes.txt", "cv-sundial-pharmacy-2026-01-02.pdf"],
      company: "Sundial Pharmacy",
    }),
    true,
  );
});

test("a tracker mark is not a file, and another company's cv is not this one", () => {
  assert.equal(tailoredCvOnDisk({ filenames: ["cv-other-co.pdf"], company: "Sundial Pharmacy" }), false);
  assert.equal(tailoredCvOnDisk({ filenames: [], company: "Sundial Pharmacy" }), false);
  assert.equal(tailoredCvOnDisk({ filenames: ["cv-sundial-pharmacy.pdf"], company: "" }), false);
});

test("a missing file tells the reader to generate one", () => {
  assert.match(TAILORED_CV_MISSING, /Generate tailored CV/);
  assert.match(TAILORED_CV_MISSING, /No tailored CV file/);
});

test("a rejected index row is not rescued by a matching name", () => {
  // /api/cv-pdf answers 404 for a rejected row and never tries names.
  assert.equal(
    tailoredCvOnDisk({ indexStatus: "rejected", filenames: ["cv-sundial-pharmacy.pdf"], company: "Sundial Pharmacy" }),
    false,
  );
  assert.equal(
    tailoredCvOnDisk({ indexStatus: "not-found", filenames: ["cv-sundial-pharmacy.pdf"], company: "Sundial Pharmacy" }),
    true,
  );
});

test("a numbered cv for another report of the same company is not this report's", () => {
  // Report 81 had no CV of its own and was shown report 80's.
  const filenames = ["080-sundial-pharmacy-cv-jane-doe-2026-01-02.pdf"];
  assert.equal(tailoredCvOnDisk({ filenames, company: "Sundial Pharmacy", reportNumber: 81 }), false);
  assert.equal(tailoredCvOnDisk({ filenames, company: "Sundial Pharmacy", reportNumber: 80 }), true);
  assert.equal(tailoredCvOnDisk({ filenames, company: "Sundial Pharmacy", reportNumber: "0080" }), true);
  // Unknown report number keeps the old company-only match.
  assert.equal(tailoredCvOnDisk({ filenames, company: "Sundial Pharmacy" }), true);
  // Unnumbered legacy names are not tied to a report.
  assert.equal(tailoredCvOnDisk({ filenames: ["cv-sundial-pharmacy-2026-01-02.pdf"], company: "Sundial Pharmacy", reportNumber: 81 }), true);
});

test("a pre-fold slug is a fallback, and another company's key is not this company's file", () => {
  // Ørsted's CV written before the fold: the readiness link must stay on.
  assert.equal(tailoredCvOnDisk({ filenames: ["007-rsted-cv-jane-doe-2026-12-01.pdf"], company: "Ørsted" }), true);
  // Both spellings on disk: the folded one is the CV this company has now.
  assert.equal(
    tailoredCvOnDisk({
      filenames: ["007-rsted-cv-jane-doe-2026-12-01.pdf", "008-orsted-cv-jane-doe-2026-12-02.pdf"],
      company: "Ørsted",
    }),
    true,
  );
  // "caf" is CAF's own key, so it is not Café's pre-fold file.
  assert.equal(
    tailoredCvOnDisk({ filenames: ["031-caf-cv-jane-doe-2026-11-09.pdf"], company: "Café", otherCompanies: ["Café", "CAF"] }),
    false,
  );
  // CAF itself still finds that file.
  assert.equal(
    tailoredCvOnDisk({ filenames: ["031-caf-cv-jane-doe-2026-11-09.pdf"], company: "CAF", otherCompanies: ["Café", "CAF"] }),
    true,
  );
});
