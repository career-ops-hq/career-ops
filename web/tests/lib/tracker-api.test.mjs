import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { GET: getTracker } = await import("../../src/app/api/tracker/route.ts");

async function withTempRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-tracker-test-"));
  mkdirSync(path.join(root, "data"), { recursive: true });
  const prevRoot = process.env.CAREER_OPS_ROOT;
  const prevCodeRoot = process.env.CAREER_OPS_CODE_ROOT;
  const prevTracker = process.env.CAREER_OPS_TRACKER;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = CODE_ROOT;
  delete process.env.CAREER_OPS_TRACKER;
  try {
    await fn(root);
  } finally {
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prevRoot;
    if (prevCodeRoot === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = prevCodeRoot;
    if (prevTracker === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = prevTracker;
    rmSync(root, { recursive: true, force: true });
  }
}

test("GET /api/tracker returns applications from data/applications.md", async () => {
  await withTempRoot(async (root) => {
    const tracker = `# Applications Tracker

| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|-----|------|-------|--------|-----|--------|-------|
| 1 | 2026-10-01 | Stripe | Direct | Staff Backend | 4.7/5 | Applied | ✅ | [001](../reports/001-stripe.md) | Applied via referral |
| 2 | 2026-10-05 | Linear | Web | Product Engineer | 4.3/5 | Evaluated | ⏳ | [002](../reports/002-linear.md) | Strong fit |
`;
    writeFileSync(path.join(root, "data", "applications.md"), tracker, "utf8");

    const res = await getTracker();
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.rootExists, true);
    assert.equal(data.applications.length, 2);
    assert.equal(data.applications[0].company, "Stripe");
    assert.equal(data.applications[0].status, "Applied");
    assert.equal(data.applications[1].company, "Linear");
    assert.equal(data.applications[1].status, "Evaluated");
  });
});

test("GET /api/tracker handles empty/missing applications.md cleanly", async () => {
  await withTempRoot(async () => {
    const res = await getTracker();
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.rootExists, true);
    assert.deepEqual(data.applications, []);
  });
});
