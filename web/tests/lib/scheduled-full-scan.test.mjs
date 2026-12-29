import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { cleanFullScan, HISTORY_ONLY_VENDORS, SWEEP_VENDORS } from "../../src/lib/scheduled-full-scan.mjs";
import { SOURCES } from "../../../scan-ats-full.mjs";
import { KNOWN_ATS_VENDORS } from "../../../ats-vendor.mjs";
import { buildScanCommand, executeJob } from "../../scripts/scheduled-jobs-runner.mjs";

const JOB_ID = "00000000-0000-4000-8000-000000000001";

test("full scan options keep the stored value when omitted, clear on null, and reject bad vendors", () => {
  const base = { skipVendors: ["paylocity"], liveness: true, report: true };
  assert.equal(cleanFullScan(undefined, base), base);
  assert.equal(cleanFullScan(null, base), undefined);
  assert.deepEqual(cleanFullScan({ skipVendors: [" Paylocity ", "paylocity"], liveness: true, junk: 1 }), {
    skipVendors: ["paylocity"],
    liveness: true,
    report: false,
  });
  assert.throws(() => cleanFullScan([]), /Invalid full scan options/);
  assert.throws(() => cleanFullScan({ vendors: "workday" }), /Invalid vendor list/);
  assert.throws(() => cleanFullScan({ skipVendors: ["a b"] }), /Invalid skipped vendor list/);
  assert.throws(() => cleanFullScan({ vendors: ["--json"] }), /Invalid vendor list/);
});

test("a job with full scan options runs the reverse-ATS sweep command", () => {
  const root = path.join(os.tmpdir(), "career-ops-fullscan-root");
  const fullScan = { skipVendors: ["paylocity"], liveness: true, report: true };
  assert.deepEqual(buildScanCommand({ engine: "full", filters: { sinceDays: 30 }, fullScan }, root), {
    script: "scan-ats-full.mjs",
    args: ["--since", "30", "--skip-vendors", "paylocity", "--liveness", "--md-out", path.join(root, "data", "reverse-ats-digests"), "--json"],
  });
  assert.deepEqual(buildScanCommand({ engine: "full", filters: { sinceDays: 7 }, fullScan: { vendors: ["paylocity"], liveness: false, report: false } }, root).args, [
    "--since", "7", "--vendors", "paylocity", "--json",
  ]);
  assert.equal(buildScanCommand({ engine: "portals", filters: { sinceDays: 7 }, fullScan }, root).script, "scan.mjs");
  assert.deepEqual(buildScanCommand({ engine: "full", filters: { sinceDays: 5, ats: ["lever"] } }, root).args, [
    "--since", "5", "--ats", "lever", "--limit", "150", "--json",
  ]);
});

test("executeJob hands the engine the sweep flags with the digest under the data root", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-fullscan-"));
  try {
    fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive:\n    - Platform\n", "utf8");
    let args = [];
    const result = executeJob(temp, {
      id: JOB_ID,
      engine: "full",
      filters: { sinceDays: 30 },
      timezone: "UTC",
      fullScan: { skipVendors: ["paylocity"], liveness: true, report: true },
    }, {
      spawnFn: (_node, command) => {
        args = command;
        return { status: 0, stdout: JSON.stringify({ postingsKept: 2 }), stderr: "" };
      },
    });
    assert.equal(result.state, "success");
    assert.equal(result.rolesFound, 2);
    assert.equal(args[0], "scan-ats-full.mjs");
    assert.equal(args[args.indexOf("--md-out") + 1], path.join(temp, "data", "reverse-ats-digests", JOB_ID));
    assert.equal(args.includes("--ats"), false);
    assert.equal(args.includes("--limit"), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("vendor lists reject non-string entries", () => {
  assert.throws(() => cleanFullScan({ vendors: [null] }), /Invalid vendor list/);
  assert.throws(() => cleanFullScan({ skipVendors: ["lever", 5] }), /Invalid skipped vendor list/);
});

test("vendor names must be ones the sweep accepts", () => {
  assert.throws(() => cleanFullScan({ vendors: ["foo"] }), /Invalid vendor list/);
  assert.throws(() => cleanFullScan({ vendors: ["hibob"] }), /Invalid vendor list/);
  assert.throws(() => cleanFullScan({ skipVendors: ["foo"] }), /Invalid skipped vendor list/);
  assert.deepEqual(cleanFullScan({ skipVendors: ["hibob"] }).skipVendors, ["hibob"]);
});

test("mirrored vendor names match the sweep's own sets", () => {
  assert.deepEqual([...SWEEP_VENDORS].sort(), Object.keys(SOURCES).sort());
  assert.deepEqual(
    [...new Set([...SWEEP_VENDORS, ...HISTORY_ONLY_VENDORS])].sort(),
    [...new Set([...Object.keys(SOURCES), ...KNOWN_ATS_VENDORS])].sort(),
  );
});

test("each job writes its digest to its own directory", () => {
  const root = path.join(os.tmpdir(), "career-ops-fullscan-root");
  const args = buildScanCommand({ id: JOB_ID, engine: "full", filters: {}, fullScan: { report: true } }, root).args;
  assert.equal(args[args.indexOf("--md-out") + 1], path.join(root, "data", "reverse-ats-digests", JOB_ID));
});

test("a digest the sweep could not write is named in the scheduled result", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-fullscan-"));
  try {
    fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive:\n    - Platform\n", "utf8");
    const result = executeJob(temp, { id: JOB_ID, engine: "full", filters: {}, timezone: "UTC", fullScan: { report: true } }, {
      spawnFn: () => ({ status: 0, stdout: JSON.stringify({ postingsKept: 2, reportError: "EEXIST: file already exists" }), stderr: "" }),
    });
    assert.equal(result.state, "success");
    assert.match(result.message, /2 matching roles.*digest was not written: EEXIST/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a sweep with missing sources says so in the scheduled result", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-fullscan-"));
  try {
    fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive:\n    - Platform\n", "utf8");
    const result = executeJob(temp, { id: JOB_ID, engine: "full", filters: {}, timezone: "UTC", fullScan: { report: true } }, {
      spawnFn: () => ({ status: 0, stdout: JSON.stringify({ postingsKept: 2, incompleteSearch: true }), stderr: "" }),
    });
    assert.equal(result.state, "success");
    assert.match(result.message, /2 matching roles\. The search was incomplete/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a digest error does not hide an incomplete search", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-fullscan-"));
  try {
    fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive:\n    - Platform\n", "utf8");
    const result = executeJob(temp, { id: JOB_ID, engine: "full", filters: {}, timezone: "UTC", fullScan: { report: true } }, {
      spawnFn: () => ({ status: 0, stdout: JSON.stringify({ postingsKept: 2, saved: true, incompleteSearch: true, reportError: "disk full" }), stderr: "" }),
    });
    assert.match(result.message, /digest was not written: disk full\. The search was incomplete/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a sweep where every board failed is a failed run, not a success with zero matches", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-fullscan-"));
  try {
    fs.writeFileSync(path.join(temp, "portals.yml"), "title_filter:\n  positive:\n    - Platform\n", "utf8");
    const run = (summary) => executeJob(temp, { id: JOB_ID, engine: "full", filters: {}, timezone: "UTC" }, {
      spawnFn: () => ({ status: 0, stdout: JSON.stringify(summary), stderr: "" }),
    });
    const failed = run({ companiesScanned: 3, unreachableBoards: 3, boardsRead: 0, postingsKept: 0 });
    assert.equal(failed.state, "failed");
    assert.match(failed.message, /Every board failed \(3 of 3\)/);
    assert.equal(run({ companiesScanned: 3, unreachableBoards: 2, boardsRead: 1, postingsKept: 0 }).state, "success");
    // A board read in part is an error and a read board at once.
    assert.equal(run({ companiesScanned: 1, unreachableBoards: 1, boardsRead: 1, postingsKept: 2 }).state, "success");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
