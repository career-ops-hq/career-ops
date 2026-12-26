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
  const { displayedRowIdentity } = await import("@/lib/displayed-row-identity.ts");
  const { findApplication } = await import("@/lib/career-ops.ts");
  return { displayedRowIdentity, findApplication };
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
  const { displayedRowIdentity, findApplication } = await load();
  writeFileSync(tracker, HEADER + ACME);
  const shown = await displayedRowIdentity(findApplication("42"));
  assert.match(shown, /^[a-f0-9]{64}$/);
  assert.equal(previewIdentity(), shown);
});

test("a page opened on one duplicate does not match the row left after cleanup", async () => {
  const { displayedRowIdentity, findApplication } = await load();
  writeFileSync(tracker, HEADER + ACME + BETA);
  const shown = await displayedRowIdentity(findApplication("42"));
  assert.match(shown, /^[a-f0-9]{64}$/);
  writeFileSync(tracker, HEADER + BETA);
  assert.notEqual(previewIdentity(), shown);
});

test("a row replaced between the page's two reads gets no hash", async () => {
  const { displayedRowIdentity, findApplication } = await load();
  writeFileSync(tracker, HEADER + ACME);
  const app = findApplication("42");
  assert.equal(app.company, "Acme");
  writeFileSync(tracker, HEADER + BETA);
  assert.equal(await displayedRowIdentity(app), null);
  writeFileSync(tracker, HEADER);
  assert.equal(await displayedRowIdentity(app), null);
});

// The web reader doesn't fold a pipe typed in Notes, so with Notes left of # it
// reads Acme as #43 while the core parser reads Beta.
test("a page showing a different row than the core finds gets no hash", async () => {
  const { displayedRowIdentity, findApplication } = await load();
  writeFileSync(tracker, [
    "| Company | Role | Notes | # | Date | Score | Status | PDF | Report |",
    "|---|---|---|---|---|---|---|---|---|",
    "| Acme | SRE | C|43 | 42 | 2026-09-01 | 4.0/5 | Applied | ❌ | — |",
    "| Beta | SRE | b | 43 | 2026-09-02 | 4.1/5 | Applied | ❌ | — |",
    "",
  ].join("\n"));
  const app = findApplication("43");
  assert.equal(app.company, "Acme");
  assert.equal(await displayedRowIdentity(app), null);
});
