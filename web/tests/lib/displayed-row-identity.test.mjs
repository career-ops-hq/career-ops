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
  const { displayedRowIdentity } = await import("@/lib/displayed-row-identity.ts");
  writeFileSync(tracker, HEADER + ACME);
  const shown = await displayedRowIdentity("42");
  assert.match(shown, /^[a-f0-9]{64}$/);
  assert.equal(previewIdentity(), shown);
});

test("a page opened on one duplicate does not match the row left after cleanup", async () => {
  const { displayedRowIdentity } = await import("@/lib/displayed-row-identity.ts");
  writeFileSync(tracker, HEADER + ACME + BETA);
  const shown = await displayedRowIdentity("42");
  writeFileSync(tracker, HEADER + BETA);
  assert.notEqual(previewIdentity(), shown);
});

test("no row with the number means no hash", async () => {
  const { displayedRowIdentity } = await import("@/lib/displayed-row-identity.ts");
  writeFileSync(tracker, HEADER + ACME);
  assert.equal(await displayedRowIdentity("99"), null);
});
