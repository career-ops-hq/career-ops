// node tests/fixtures/pipeline-commute.mjs prints a fresh disposable data root
// with a tracker and the commute plugin's data/commute.tsv, for
// pipeline-commute.browser.test.mjs. Every company, URL and place is fictional.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-commute-"));
for (const dir of ["data", "reports"]) fs.mkdirSync(path.join(root, dir));
fs.writeFileSync(path.join(root, ".commute-fixture"), "fictional-only\n");
const job = (slug) => `https://jobs.example.com/${slug}`;
fs.writeFileSync(path.join(root, "data/applications.md"), `# Fictional browser fixture

| # | Date | Company | Role | Location | Score | Status | PDF | Report | Notes | URL |
|---|------|---------|------|----------|-------|--------|-----|--------|-------|-----|
| 21 | 2026-11-02 | Fixture Near | Engineer | Berlin | 4.4/5 | Evaluated | — | [21](../reports/021-fixture-near.md) | Fictional fixture only | ${job("near")} |
| 22 | 2026-11-02 | Fixture Edge | Designer | Berlin | 4.0/5 | Applied | — | | Fictional fixture only | ${job("edge")} |
| 23 | 2026-11-02 | Fixture Far | Analyst | Hamburg | 3.9/5 | Evaluated | — | | Fictional fixture only | ${job("far")} |
| 24 | 2026-11-02 | Fixture Remote | Writer | Remote | 3.5/5 | Evaluated | — | | Fictional fixture only | ${job("remote")} |
| 25 | 2026-11-02 | Fixture Unknown | Tester | Atlantis | 3.2/5 | Evaluated | — | | Fictional fixture only | ${job("unknown")} |
| 26 | 2026-11-02 | Fixture Stale | Manager | Munich | 4.1/5 | Evaluated | — | | Fictional fixture only | ${job("stale")} |
| 27 | 2026-11-02 | Fixture Missing | Support | Leipzig | 3.0/5 | Evaluated | — | | Fictional fixture only | ${job("missing")} |
`);
fs.writeFileSync(path.join(root, "reports/021-fixture-near.md"), `# Fixture Near — Engineer\n\n**URL:** ${job("near")}\n\nFictional browser test report.\n`);
fs.writeFileSync(path.join(root, "cv.md"), "# Fictional browser fixture\n\nNot a real candidate.\n");
// The plugin's own columns. Edge sits exactly on the 45 min limit the suite
// uses, Far one minute over it. Stale was computed for a place the posting has
// since left. The last lines are malformed and must not break the page.
const row = (slug, location, precision, km, min) => [job(slug), location, precision, "52.50000", "13.40000", km, min, "2026-11-30", "1"].join("\t");
fs.writeFileSync(path.join(root, "data/commute.tsv"), [
  "url\tlocation\tprecision\tlat\tlon\tkm\tmin\tchecked\tfactor",
  row("near", "Berlin", "address", "18", "25"),
  row("edge", "Berlin", "poi", "40", "45"),
  row("far", "Hamburg", "city", "41", "46"),
  [job("remote"), "Remote", "remote", "", "", "", "", "2026-11-30", "1"].join("\t"),
  [job("unknown"), "Atlantis", "unknown", "", "", "", "", "2026-11-30", "1"].join("\t"),
  row("stale", "Berlin", "address", "5", "10"),
  "not a row at all",
  row("missing-typo", "Leipzig", "city", "x", "soon"),
].join("\n") + "\n");
console.log(root);
