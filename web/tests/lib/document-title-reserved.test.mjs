import assert from "node:assert/strict";
import { test } from "node:test";
import { namesForReport, presentDocument } from "../../src/lib/document-title.mjs";

// `reports/NNN-RESERVED.md` is a reservation sentinel, never a real report
// (report-files.mjs isReservedReportFile). A tracker row whose Report cell
// still links the sentinel does not own report N: the number can be released
// and handed to another posting, so it must not supply company and role.
test("a Report cell linking a -RESERVED sentinel is not the report", () => {
  const applications = [
    { n: "29", company: "Acme Corp", role: "Data Analyst", report: "[006](../reports/006-RESERVED.md)" },
  ];
  assert.deepEqual(namesForReport(applications, "6"), { company: "", role: "" });
  assert.deepEqual(namesForReport(applications, "006"), { company: "", role: "" });
  const presented = presentDocument({ kind: "cv", filename: "cv-acme-006.pdf", reportId: "6" }, applications);
  assert.equal(presented.title, "Tailored CV");
  assert.equal(presented.company, "");
});

test("the same row still names the report once its cell links the real report", () => {
  const applications = [
    { n: "29", company: "Acme Corp", role: "Data Analyst", report: "[006](../reports/006-acme-2026-01-05.md)" },
  ];
  assert.deepEqual(namesForReport(applications, "6"), { company: "Acme Corp", role: "Data Analyst" });
});
