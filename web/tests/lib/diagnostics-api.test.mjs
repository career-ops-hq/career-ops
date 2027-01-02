import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";
import { NODE_SUPPORT_RANGE } from "../../src/lib/diagnostics-domain.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { GET: getDiagnostics } = await import("../../src/app/api/diagnostics/route.ts");

async function withTempRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-diag-test-"));
  mkdirSync(path.join(root, "data"), { recursive: true });
  mkdirSync(path.join(root, "config"), { recursive: true });
  const prevRoot = process.env.CAREER_OPS_ROOT;
  const prevCodeRoot = process.env.CAREER_OPS_CODE_ROOT;
  const prevTracker = process.env.CAREER_OPS_TRACKER;
  const prevProfile = process.env.CAREER_OPS_PROFILE;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = CODE_ROOT;
  delete process.env.CAREER_OPS_TRACKER;
  delete process.env.CAREER_OPS_PROFILE;
  try {
    await fn(root);
  } finally {
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prevRoot;
    if (prevCodeRoot === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = prevCodeRoot;
    if (prevTracker === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = prevTracker;
    if (prevProfile === undefined) delete process.env.CAREER_OPS_PROFILE;
    else process.env.CAREER_OPS_PROFILE = prevProfile;
    rmSync(root, { recursive: true, force: true });
  }
}

test("diagnostics GET reports runtime, CAREER_OPS_PROFILE, and CAREER_OPS_TRACKER state", async () => {
  await withTempRoot(async (root) => {
    writeFileSync(path.join(root, "cv.md"), "# CV\n", "utf8");
    const customProfile = path.join(root, "custom-profile.yml");
    writeFileSync(customProfile, "candidate:\n  name: Test\n", "utf8");
    process.env.CAREER_OPS_PROFILE = customProfile;

    const customTracker = path.join(root, "custom-tracker.md");
    writeFileSync(customTracker, "# Applications Tracker\n", "utf8");
    process.env.CAREER_OPS_TRACKER = customTracker;

    const res = await getDiagnostics();
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.root, root);
    const profileCheck = data.checks.find((c) => c.name.includes("Targeting Profile"));
    assert.equal(profileCheck.status, "ok");
    const trackerCheck = data.checks.find((c) => c.name.includes("Applications Tracker"));
    assert.equal(trackerCheck.details, "Active");
    const nodeCheck = data.checks.find((c) => c.name === "Node.js Runtime");
    assert.ok(nodeCheck.details.includes(NODE_SUPPORT_RANGE), `expected ${nodeCheck.details} to include ${NODE_SUPPORT_RANGE}`);
  });
});
