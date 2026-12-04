import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { GET: getTraining, POST: postTraining } = await import("../../src/app/api/training/route.ts");

async function withTempRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-training-test-"));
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

test("training GET/POST reads and appends sanitized TSV rows", async () => {
  await withTempRoot(async () => {
    const bad = await postTraining(
      new Request("http://fixture.invalid/api/training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: "", subject: "Algorithms" }),
      }),
    );
    assert.equal(bad.status, 400);

    const ok = await postTraining(
      new Request("http://fixture.invalid/api/training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: "CodeSignal\tPro",
          subject: "Backend\nArchitecture",
          score: "600/600",
          status: "Passed",
          notes: "Clean\trun",
        }),
      }),
    );
    assert.equal(ok.status, 200);

    const listRes = await getTraining();
    assert.equal(listRes.status, 200);
    const data = await listRes.json();
    assert.equal(data.assessments.length, 1);
    assert.equal(data.assessments[0].platform, "CodeSignal Pro");
    assert.equal(data.assessments[0].subject, "Backend Architecture");
    assert.equal(data.assessments[0].notes, "Clean run");
  });
});
