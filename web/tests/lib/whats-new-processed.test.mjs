// A posting the CLI triaged on a processed (`- [x]`) pipeline row must not be
// listed as "new" again (#9162).
//
// Driven through the real handler, like whats-new-read-failure.test.mjs: the
// suppression is a claim about what /api/whats-new ANSWERS, and asserting it
// off the source would pass on a route that never calls processedUrlKeys().
// Each case runs in its own child because the @/ loader registers
// process-wide and CAREER_OPS_ROOT is read at module load.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const WEB = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
// A file:// URL, not a bare path: `--import` takes a module SPECIFIER and on
// Windows an absolute path begins with a drive letter, which Node reads as a
// URL scheme (see whats-new-read-failure.test.mjs).
const LOADER = pathToFileURL(join(WEB, "tests", "helpers", "web-ts-alias-loader.mjs")).href;

const DRIVER = `
const { GET } = await import("@/app/api/whats-new/route.ts");
const res = await GET(new Request("http://localhost/api/whats-new"));
console.log(JSON.stringify({ status: res.status, body: await res.json() }));
`;

// collectWhatsNew skips line 1 as the header, so a history without one is
// never walked and every case below would pass on an empty week.
const HISTORY_HEADER = "url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\n";

const roots = [];
function makeRoot(prepare) {
  const dir = mkdtempSync(join(tmpdir(), "co-whatsnew-processed-"));
  roots.push(dir);
  mkdirSync(join(dir, "data"), { recursive: true });
  prepare?.(dir);
  return dir;
}

/** The handler's answer, from a child with the alias loader registered. */
function callRoute(root, env = {}) {
  const driver = join(root, "driver.mjs");
  writeFileSync(driver, DRIVER);
  const out = execFileSync(
    process.execPath,
    ["--experimental-strip-types", "--import", LOADER, driver],
    {
      cwd: WEB,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: "", CAREER_OPS_TRACKER: "", CAREER_OPS_PIPELINE: "", CAREER_OPS_SCAN_HISTORY: "", ...env },
    },
  );
  // The loader prints deprecation notices to stderr; the payload is the last
  // stdout line.
  return JSON.parse(out.trim().split("\n").filter(Boolean).at(-1));
}

function writeHistory(dir, ...rows) {
  writeFileSync(join(dir, "data", "scan-history.tsv"), HISTORY_HEADER + rows.join(""));
}

const today = () => new Date().toISOString().slice(0, 10);

test("a row processed in the CAREER_OPS_PIPELINE inbox is not 'new'", () => {
  // The CLI triages into the lane file (#9088), so the route reads it too.
  const root = makeRoot((dir) => {
    writeHistory(dir, `https://boards.example.com/jobs/1\t${today()}\tother\tSenior PM\tAcme\tadded\tRemote\n`);
    writeFileSync(join(dir, "data", "pipeline.md"), "# Pipeline\n\n## Processed\n");
    writeFileSync(join(dir, "lane.md"), "# Pipeline\n\n## Processed\n\n- [x] https://boards.example.com/jobs/1 | Acme | Senior PM\n");
  });
  assert.equal(callRoute(root).body.count, 1, "the default inbox does not hold the row");
  const lane = callRoute(root, { CAREER_OPS_PIPELINE: join(root, "lane.md") });
  assert.equal(lane.status, 200);
  assert.equal(lane.body.count, 0);
});

test("a posting triaged on a processed row is not 'new'", () => {
  // A triage FAIL writes no tracker row, so evaluatedKeys never saw it. Before
  // this, the scan row stayed on Home for the whole window.
  const res = callRoute(makeRoot((dir) => {
    writeHistory(dir, `https://boards.example.com/jobs/1\t${today()}\tother\tSenior PM\tAcme\tadded\tRemote\n`);
    writeFileSync(join(dir, "data", "pipeline.md"), [
      "# Pipeline",
      "## Processed",
      "- [x] #-- | https://boards.example.com/jobs/1 | Acme | Senior PM | skipped (triage FAIL 2.6/5: domain)",
    ].join("\n"));
  }));

  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { offers: [], count: 0 });
});

test("a struck-out processed row hides the posting too", () => {
  const res = callRoute(makeRoot((dir) => {
    writeHistory(dir, `https://jobs.example.com/abc\t${today()}\tother\tTPM\tGlobex\tadded\tRemote\n`);
    writeFileSync(join(dir, "data", "pipeline.md"), [
      "## Processed",
      "- [x] ~~https://jobs.example.com/abc | Globex | TPM~~ — skipped: triage FAIL 1.5/5",
    ].join("\n"));
  }));

  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { offers: [], count: 0 });
});

test("an aggregator URL only in the processed row's note hides the scan row", () => {
  // The CLI evaluated the employer's own page; the aggregator listing the scan
  // found is named only in the note. Company + role cannot match (tracker:
  // "Globex Corp" / "Technical Program Manager", scan: "Globex" / "TPM").
  const res = callRoute(makeRoot((dir) => {
    writeHistory(dir, `https://www.linkedin.com/jobs/view/42/\t${today()}\tlinkedin\tTPM\tGlobex\tadded\tRemote\n`);
    writeFileSync(join(dir, "data", "applications.md"), [
      "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
      "|---|---|---|---|---|---|---|---|---|",
      "| 143 | 2026-12-01 | Globex Corp | Technical Program Manager | 3.6/5 | Evaluated | | | |",
    ].join("\n"));
    writeFileSync(join(dir, "data", "pipeline.md"), [
      "## Processed",
      "- [x] #143 | https://jobs.globex.com/789 | Globex Corp | Technical Program Manager | 3.6/5 | PDF ✅ — via LinkedIn https://www.linkedin.com/jobs/view/42/",
    ].join("\n"));
  }));

  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { offers: [], count: 0 });
});

test("the same URL left open in the inbox is still a new match", () => {
  // The negative control: an unchecked `- [ ]` row is not triaged, so the
  // suppression must not read the whole file as done.
  const res = callRoute(makeRoot((dir) => {
    writeHistory(dir, `https://boards.example.com/jobs/1\t${today()}\tother\tSenior PM\tAcme\tadded\tRemote\n`);
    writeFileSync(join(dir, "data", "pipeline.md"), [
      "## Pending",
      "- [ ] https://boards.example.com/jobs/1 | Acme | Senior PM",
    ].join("\n"));
  }));

  assert.equal(res.status, 200);
  assert.equal(res.body.count, 1);
  assert.equal(res.body.offers[0].url, "https://boards.example.com/jobs/1");
});

test("a processed row for a different posting leaves this one alone", () => {
  const res = callRoute(makeRoot((dir) => {
    writeHistory(dir, `https://boards.example.com/jobs/2\t${today()}\tother\tSenior PM\tAcme\tadded\tRemote\n`);
    writeFileSync(join(dir, "data", "pipeline.md"), [
      "## Processed",
      "- [x] #-- | https://boards.example.com/jobs/1 | Acme | Senior PM | skipped (triage FAIL 2.6/5: domain)",
    ].join("\n"));
  }));

  assert.equal(res.status, 200);
  assert.equal(res.body.count, 1);
  assert.equal(res.body.offers[0].url, "https://boards.example.com/jobs/2");
});

test("a pipeline that cannot be read is reported, not read as 'nothing triaged'", () => {
  // A broken pipeline.md read as empty would put every triaged posting back on
  // Home with no signal — the same failure mode the broken scan history was
  // fixed for. A directory where the file should be throws EISDIR, which
  // reproduces as a non-root user and on every platform the suite runs on.
  const res = callRoute(makeRoot((dir) => {
    writeHistory(dir, `https://boards.example.com/jobs/1\t${today()}\tother\tSenior PM\tAcme\tadded\tRemote\n`);
    mkdirSync(join(dir, "data", "pipeline.md"));
  }));

  assert.equal(res.status, 500);
  assert.match(res.body.error ?? "", /pipeline could not be read/i);
  assert.match(res.body.error ?? "", /EISDIR/);
  assert.deepEqual(res.body.offers, []);
  assert.equal(res.body.count, 0);
});

process.on("exit", () => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});
