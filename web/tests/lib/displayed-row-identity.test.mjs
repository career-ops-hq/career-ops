// The report page hashes the row it shows, and the delete dialog compares that
// with the hash the CLI's dry run prints (#9081). Both sides run for real here:
// if they ever hashed a row differently, the dashboard could delete nothing.
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";
import { parseRowIdentity } from "../../src/lib/tracker-delete-output.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const dir = mkdtempSync(join(tmpdir(), "co-displayed-row-"));
const tracker = join(dir, "applications.md");
const ENV = { CAREER_OPS_CODE_ROOT: REPO, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: "", CAREER_OPS_TRACKER: tracker };
const savedEnv = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));

const HEADER = "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n";
const ACME = "| 42 | 2026-09-01 | Acme | SRE | 4.0/5 | Applied | ❌ | [42](reports/042-acme.md) | C|C++ |\n";
const BETA = "| 42 | 2026-09-02 | Beta | SRE | 4.1/5 | Applied | ❌ | — | b |\n";

before(() => Object.assign(process.env, ENV));
after(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true });
});

async function load() {
  const { displayedRow } = await import("@/lib/displayed-row-identity.ts");
  const { findApplication } = await import("@/lib/career-ops.ts");
  return { displayedRow, findApplication };
}

function previewIdentity() {
  const r = spawnSync(process.execPath, [join(REPO, "tracker.mjs"), "delete", "--num", "42", "--dry-run"], {
    encoding: "utf-8",
    timeout: 30_000,
    env: { ...process.env, CAREER_OPS_TRACKER_DB: join(dir, "applications.db") },
  });
  assert.equal(r.status, 0, r.stderr);
  return parseRowIdentity(r.stderr);
}

test("the page's hash is the one the delete preview prints for the same row", async () => {
  const { displayedRow, findApplication } = await load();
  writeFileSync(tracker, HEADER + ACME);
  const { app, rowIdentity } = await displayedRow("42");
  assert.deepEqual(app, findApplication("42"));
  assert.match(rowIdentity, /^[a-f0-9]{64}$/);
  assert.equal(previewIdentity(), rowIdentity);
});

test("a page opened on one duplicate does not match the row left after cleanup", async () => {
  const { displayedRow } = await load();
  writeFileSync(tracker, HEADER + ACME + BETA);
  const { app, rowIdentity } = await displayedRow("42");
  assert.equal(app.company, "Acme");
  assert.match(rowIdentity, /^[a-f0-9]{64}$/);
  writeFileSync(tracker, HEADER + BETA);
  assert.notEqual(previewIdentity(), rowIdentity);
});

test("a number on no row, or no tracker, shows no application", async () => {
  const { displayedRow } = await load();
  const none = { app: null, rowIdentity: null };
  writeFileSync(tracker, HEADER + ACME);
  assert.deepEqual(await displayedRow("43"), none);
  assert.deepEqual(await displayedRow("42abc"), none);
  rmSync(tracker);
  assert.deepEqual(await displayedRow("42"), none);
});

// The web reader doesn't fold a pipe typed in Notes, so with Notes left of # it
// reads Acme as #43 while the core parser reads Beta.
test("a page showing a different row than the core finds gets no hash", async () => {
  const { displayedRow } = await load();
  writeFileSync(tracker, [
    "| Company | Role | Notes | # | Date | Score | Status | PDF | Report |",
    "|---|---|---|---|---|---|---|---|---|",
    "| Acme | SRE | C|43 | 42 | 2026-09-01 | 4.0/5 | Applied | ❌ | — |",
    "| Beta | SRE | b | 43 | 2026-09-02 | 4.1/5 | Applied | ❌ | — |",
    "",
  ].join("\n"));
  const { app, rowIdentity } = await displayedRow("43");
  assert.equal(app.company, "Acme");
  assert.equal(rowIdentity, null);
});

// Here every cell the web reader shows is the same for both rows: it reads the
// first as #42 with Notes "C" too. Only the line tells them apart.
test("a misread row gets no hash when another row has the same cells", async () => {
  const { displayedRow } = await load();
  writeFileSync(tracker, [
    "| Date | Company | Role | Score | Status | PDF | Report | Notes | # |",
    "|---|---|---|---|---|---|---|---|---|",
    "| 2026-09-01 | Acme | SRE | 4.0/5 | Applied | ❌ | — | C|42 | 43 |",
    "| 2026-09-01 | Acme | SRE | 4.0/5 | Applied | ❌ | — | C | 42 |",
    "",
  ].join("\n"));
  assert.match(previewIdentity(), /^[a-f0-9]{64}$/);
  const { app, rowIdentity } = await displayedRow("42");
  assert.equal(app.company, "Acme");
  assert.equal(rowIdentity, null);
});
