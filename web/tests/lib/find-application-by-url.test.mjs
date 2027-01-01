import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const { findApplicationByUrl } = await import("../../src/lib/find-application-by-url.ts");

// Tracker rows carry the posting under URL and, when the board uses a separate
// application form, that form under Apply Link. Both are compared through
// canonicalJobKey(), so a lookup matches whichever spelling of the posting a
// row stored (and the header aliases are copied into the fixture so the test
// does not depend on the checkout's code root).
const ASHBY_JOB = "123e4567-e89b-12d3-a456-426614174000";
const LEVER_JOB = "223e4567-e89b-12d3-a456-426614174000";
const HOOLI_JOB = "323e4567-e89b-12d3-a456-426614174000";

function withUrlTracker(fn) {
  const root = mkdtempSync(join(tmpdir(), "find-app-url-"));
  mkdirSync(join(root, "data"));
  mkdirSync(join(root, "reports"));
  const aliasFile = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "tracker-aliases.json");
  copyFileSync(aliasFile, join(root, "tracker-aliases.json"));
  writeFileSync(join(root, "data", "applications.md"), [
    "| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL | Apply Link |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    `| 7 | 2026-07-01 | Acme | Engineer | 4.5/5 | Evaluated | | | | [posting](https://jobs.ashbyhq.com/acme/${ASHBY_JOB}) | |`,
    `| 12 | 2026-07-02 | Globex | Analyst | 4.0/5 | Evaluated | | | | https://jobs.lever.co/globex/${LEVER_JOB} | [apply](https://jobs.lever.co/globex/${LEVER_JOB}/apply) |`,
    "| 14 | 2026-07-03 | Initech | SRE | 4.0/5 | Evaluated | | | | https://boards.greenhouse.io/initech/jobs/7654321?gh_src=abc123 | |",
    "| 15 | 2026-07-04 | Umbrella | Data Engineer | 4.0/5 | Evaluated | | | | | [apply](https://apply.workable.com/umbrella/j/AB12CD34/apply) |",
    // URL and Apply Link name the role on two different boards, so their keys
    // differ and each one has to match on its own.
    `| 16 | 2026-07-05 | Hooli | Platform Engineer | 4.0/5 | Evaluated | | | | https://jobs.lever.co/hooli/${HOOLI_JOB} | https://boards.greenhouse.io/hooli/jobs/2468024 |`,
  ].join("\n"));
  // CAREER_OPS_ROOT points the readers at this fixture; a CAREER_OPS_TRACKER
  // left in the environment would send them to another file.
  const saved = {
    CAREER_OPS_ROOT: process.env.CAREER_OPS_ROOT,
    CAREER_OPS_TRACKER: process.env.CAREER_OPS_TRACKER,
  };
  process.env.CAREER_OPS_ROOT = root;
  delete process.env.CAREER_OPS_TRACKER;
  try {
    return fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
}

test("findApplicationByUrl matches a row by its posting URL or its application URL", () => {
  withUrlTracker(() => {
    // Ashby: the description URL and its /application form are one posting.
    assert.equal(findApplicationByUrl(`https://jobs.ashbyhq.com/acme/${ASHBY_JOB}`)?.company, "Acme");
    assert.equal(findApplicationByUrl(`https://jobs.ashbyhq.com/acme/${ASHBY_JOB}/application`)?.company, "Acme");
    assert.equal(findApplicationByUrl(`https://jobs.ashbyhq.com/acme/${ASHBY_JOB}/application?utm_source=linkedin`)?.company, "Acme");
    assert.equal(findApplicationByUrl(`https://jobs.ashbyhq.com/acme/${ASHBY_JOB}?utm_campaign=x`)?.company, "Acme");
    // Lever: the row's URL and its separate Apply Link both resolve to the row.
    assert.equal(findApplicationByUrl(`https://jobs.lever.co/globex/${LEVER_JOB}`)?.company, "Globex");
    assert.equal(findApplicationByUrl(`https://jobs.lever.co/globex/${LEVER_JOB}/apply`)?.company, "Globex");
    assert.equal(findApplicationByUrl(`https://jobs.lever.co/globex/${LEVER_JOB}/apply/`)?.company, "Globex");
    // Greenhouse: a tracking param on the stored URL does not break the lookup.
    assert.equal(findApplicationByUrl("https://boards.greenhouse.io/initech/jobs/7654321")?.company, "Initech");
    // Workable: the row stored only the application form; the board URL still matches.
    assert.equal(findApplicationByUrl("https://apply.workable.com/umbrella/j/AB12CD34")?.company, "Umbrella");
    assert.equal(findApplicationByUrl("https://apply.workable.com/umbrella/j/ab12cd34/")?.company, "Umbrella");
    // A row whose URL and Apply Link carry different keys is found by either one.
    assert.equal(findApplicationByUrl(`https://jobs.lever.co/hooli/${HOOLI_JOB}`)?.company, "Hooli");
    assert.equal(findApplicationByUrl(`https://jobs.lever.co/hooli/${HOOLI_JOB}/apply`)?.company, "Hooli");
    assert.equal(findApplicationByUrl("https://boards.greenhouse.io/hooli/jobs/2468024")?.company, "Hooli");
    // No tracker row and inputs with no URL key stay null.
    assert.equal(findApplicationByUrl("https://jobs.ashbyhq.com/unknown/987e4567-e89b-12d3-a456-426614174000"), null);
    assert.equal(findApplicationByUrl(""), null);
    assert.equal(findApplicationByUrl("not a url"), null);
  });
});
