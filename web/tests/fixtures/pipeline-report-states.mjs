// node tests/fixtures/pipeline-report-states.mjs prints a fresh disposable data
// root for pipeline-report-states.browser.test.mjs: row 11 has a readable
// report, and row 12 links a reports/ entry that is a directory, so reading it
// throws EISDIR even when the server runs as root. Rows 13 and 14 link
// reports with other numbers: row 13 was re-evaluated, from report 13 to 14,
// and row 14 is another company's, on report 15.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-report-states-"));
for (const dir of ["data", "reports", "output"]) fs.mkdirSync(path.join(root, dir));
fs.writeFileSync(path.join(root, ".inline-status-fixture"), "fictional-only\n");
fs.writeFileSync(path.join(root, "data/applications.md"), `# Fictional browser fixture

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 11 | 2026-10-02 | Fixture States Co | Engineer | 4.2/5 | Evaluated | — | [11](../reports/011-fixture-states-co.md) | Fictional fixture only |
| 12 | 2026-10-02 | Fixture Broken Co | Designer | 3.8/5 | Evaluated | — | [12](../reports/012-fixture-broken.md) | Fictional fixture only |
| 13 | 2026-10-09 | Fixture Again Co | Analyst | 4.4/5 | Evaluated | ✅ | [14](../reports/014-fixture-again-co-2026-10-09.md) | Fictional fixture only |
| 14 | 2026-10-09 | Fixture Other Co | Analyst | 4.1/5 | Evaluated | ✅ | [15](../reports/015-fixture-other-co-2026-10-09.md) | Fictional fixture only |
`);
fs.writeFileSync(
  path.join(root, "reports/011-fixture-states-co.md"),
  "# Fixture States Co — Engineer\n\n**URL:** https://jobs.fixture-states.example/engineer\n\nFictional browser test report.\n",
);
fs.mkdirSync(path.join(root, "reports/012-fixture-broken.md"));
for (const [report, slug, company, date] of [
  ["013", "fixture-again-co", "Fixture Again Co", "2026-10-02"],
  ["014", "fixture-again-co", "Fixture Again Co", "2026-10-09"],
  ["015", "fixture-other-co", "Fixture Other Co", "2026-10-09"],
]) {
  fs.writeFileSync(path.join(root, `reports/${report}-${slug}-${date}.md`), `# Evaluation: ${company} -- Analyst\n\nFictional browser test report.\n`);
  fs.writeFileSync(path.join(root, `output/${report}-${slug}-cv-jane-doe-${date}.pdf`), `%PDF-1.4\n% CV for report ${report}\n`);
}
// Report 13's CV is also the newest file, so a link that names no report opens it.
const newer = new Date(Date.now() + 60_000);
fs.utimesSync(path.join(root, "output/013-fixture-again-co-cv-jane-doe-2026-10-02.pdf"), newer, newer);
// No row for report 13: merge-tracker.mjs moves it to the new report, whose own
// CV then replaces it. The outdated CV stays in output/.
fs.writeFileSync(path.join(root, "data/pdf-index.tsv"), `# report\tpdf\thtml\tformat\tdate
014\toutput/014-fixture-again-co-cv-jane-doe-2026-10-09.pdf\t\ta4\t2026-10-09
015\toutput/015-fixture-other-co-cv-jane-doe-2026-10-09.pdf\t\ta4\t2026-10-09
`);
fs.writeFileSync(path.join(root, "cv.md"), "# Fictional browser fixture\n\nNot a real candidate.\n");
console.log(root);
