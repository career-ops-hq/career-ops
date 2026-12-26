// A first application recorded from the Workspace creates the tracker where
// every CLI writer creates it: {data root}/data/applications.md.
//
// syncKitToTracker() wrote the default header at the tracker READ path before
// merging. With no tracker yet, that path is the legacy root applications.md,
// so the first tracker, and the status-log.tsv set-status writes beside it,
// landed at the data root. merge-tracker.mjs creates a missing tracker at the
// canonical write path (path-resolver.mjs resolveTrackerPathForWrite), with
// the URL column, but it found the root file already there.
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { after, test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import "../helpers/web-ts-alias-loader.mjs";

const previous = {
  CAREER_OPS_ROOT: process.env.CAREER_OPS_ROOT,
  CAREER_OPS_CODE_ROOT: process.env.CAREER_OPS_CODE_ROOT,
  CAREER_OPS_TRACKER: process.env.CAREER_OPS_TRACKER,
};
const root = realpathSync(await mkdtemp(join(tmpdir(), "career-ops-kit-first-tracker-")));
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
process.env.CAREER_OPS_ROOT = root;
process.env.CAREER_OPS_CODE_ROOT = repoRoot;
delete process.env.CAREER_OPS_TRACKER;
await mkdir(join(root, "data", "application-kits"), { recursive: true });

const { syncKitToTracker } = await import("../../src/lib/application-kit-route-helpers.ts");

after(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test("the first kit creates data/applications.md, not a tracker at the data root", async () => {
  const result = await syncKitToTracker({ id: "kit-first", company: "Acme", role: "Platform Engineer", appliedAt: "2026-12-01" });
  assert.equal(existsSync(join(root, "applications.md")), false, "no tracker at the data root");
  assert.equal(existsSync(join(root, "status-log.tsv")), false, "no status log at the data root");
  const tracker = readFileSync(join(root, "data", "applications.md"), "utf8");
  // merge-tracker's own first-run header, URL column included.
  assert.match(tracker, /^\| # \| Date \| Company \| Role \| Score \| Status \| PDF \| Report \| Notes \| URL \|$/m);
  const row = tracker.split("\n").find((line) => line.includes("Acme"));
  assert.ok(row, tracker);
  assert.match(row, /\| Applied \|/);
  assert.equal(result.rowNum, Number.parseInt(row.split("|")[1], 10));
  assert.ok(existsSync(join(root, "data", "status-log.tsv")), "the status log sits beside the tracker");
});

test("control: a blank tracker that exists is still given its header and used", async () => {
  const blankRoot = realpathSync(await mkdtemp(join(tmpdir(), "career-ops-kit-blank-tracker-")));
  await mkdir(join(blankRoot, "data", "application-kits"), { recursive: true });
  await writeFile(join(blankRoot, "data", "applications.md"), "\n");
  process.env.CAREER_OPS_ROOT = blankRoot;
  try {
    await syncKitToTracker({ id: "kit-blank", company: "Globex", role: "Analyst", appliedAt: "2026-12-02" });
    const tracker = readFileSync(join(blankRoot, "data", "applications.md"), "utf8");
    assert.match(tracker, /^# Applications Tracker/);
    assert.ok(tracker.split("\n").some((line) => line.includes("Globex") && line.includes("| Applied |")), tracker);
    assert.equal(existsSync(join(blankRoot, "applications.md")), false);
  } finally {
    process.env.CAREER_OPS_ROOT = root;
  }
});
