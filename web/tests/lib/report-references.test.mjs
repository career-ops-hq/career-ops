// Parity and ownership tests for the web report-reference helpers.
// The web build cannot import tracker-parse.mjs, so the membership test is
// mirrored in report-references.mjs and compared with the core here.
//
// Run: node --test tests/lib/report-references.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractTrackerReportNumbers as webNumbers,
  referencedByAnother,
  reportReferenceCounts,
  rowReportReferences,
} from "../../src/lib/report-references.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { extractTrackerReportNumbers: coreNumbers } = await import(
  pathToFileURL(join(ROOT, "tracker-parse.mjs")).href
);

const CASES = [
  ["[8](../reports/008-acme-2026-10-01.md)", ""],
  ["[5](../reports/003-globex-2026-10-02.md)", ""],
  ["reports/012-role.md", ""],
  ["—", "[see](../reports/003-globex-2026-10-02.md)"],
  ["", "[see](../reports/003-globex-2026-10-02.md)"],
  ["[8](../reports/008-acme-2026-10-01.md)", "[see](../reports/003-globex-2026-10-02.md)"],
  ["[report](https://example.com/reports/003-globex.md)", ""],
  ["—", "[9](../notes/9-thing.md)"],
  ["[1](../reports/001-acme-(berlin)-2026-10-01.md)", ""],
  ["[3](<../reports/003-acme.md>)", ""],
  ["see [010] before [011](../reports/011-acme.md)", ""],
  ["—", "remote"],
  [undefined, undefined],
];

test("web extractTrackerReportNumbers matches the core for representative cells", () => {
  for (const [report, notes] of CASES) {
    assert.deepEqual(
      webNumbers(report, notes),
      coreNumbers(report, notes),
      `parity: ${JSON.stringify(report)} / ${JSON.stringify(notes)}`,
    );
  }
});

test("Report and Notes references are unioned without duplicates", () => {
  assert.deepEqual(
    rowReportReferences(
      "[8](../reports/008-acme-2026-10-01.md)",
      "[see](../reports/003-globex-2026-10-02.md)",
    ),
    [8, 3],
  );
  assert.deepEqual(
    rowReportReferences(
      "[3](../reports/003-acme.md)",
      "[see](../reports/003-globex-2026-10-02.md)",
    ),
    [3],
  );
  assert.deepEqual(webNumbers("[8](../reports/008-acme.md)", "[see](../reports/003-globex.md)"), [8]);
});

test("a Notes mention beside a Report link still claims that report number", () => {
  const rows = [
    { report: "[8](../reports/008-acme-2026-10-01.md)", notes: "[see](../reports/003-globex-2026-10-02.md)" },
    { report: "", notes: "" },
  ];
  const counts = reportReferenceCounts(rows);
  assert.equal(counts.get(8), 1);
  assert.equal(counts.get(3), 1);
  assert.equal(referencedByAnother(counts, rows[1], 3), true);
  assert.equal(referencedByAnother(counts, rows[0], 3), false);
  assert.equal(referencedByAnother(counts, rows[0], 8), false);
});

test("a row's own Notes reference does not block its filename fallback", () => {
  const rows = [
    { report: "[8](../reports/008-missing.md)", notes: "[see](../reports/003-acme.md)" },
  ];
  const counts = reportReferenceCounts(rows);
  assert.equal(referencedByAnother(counts, rows[0], 3), false);
  assert.equal(referencedByAnother(counts, undefined, 3), true);
});
