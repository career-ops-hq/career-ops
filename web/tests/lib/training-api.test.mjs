import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAssessments } from "../../../assessment-log.mjs";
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

test("training GET/POST delegates writes to assessment-log.mjs add and preserves the 8-column contract", async () => {
  await withTempRoot(async (root) => {
    const emptyRes = await getTraining();
    assert.equal(emptyRes.status, 200);
    assert.deepEqual(await emptyRes.json(), { assessments: [] });

    const missingCompany = await postTraining(
      new Request("http://fixture.invalid/api/training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: "HackerRank", subject: "Algorithms" }),
      }),
    );
    assert.equal(missingCompany.status, 400);

    const badPct = await postTraining(
      new Request("http://fixture.invalid/api/training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          company: "Northwind\tRobotics",
          platform: "CodeSignal",
          subject: "Backend",
          score: "600/600",
        }),
      }),
    );
    assert.equal(badPct.status, 400);

    const badFlagToken = await postTraining(
      new Request("http://fixture.invalid/api/training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          company: "Northwind Robotics",
          platform: "CodeSignal",
          subject: "Backend",
          notes: "-h",
        }),
      }),
    );
    assert.equal(badFlagToken.status, 400);

    const ok = await postTraining(
      new Request("http://fixture.invalid/api/training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          company: "Northwind\tRobotics",
          reportNum: "042",
          platform: "CodeSignal\tPro",
          subject: "Backend\nArchitecture",
          threshold: "70%",
          score: "95%",
          staleNote: "Clean\trun",
        }),
      }),
    );
    assert.equal(ok.status, 200);

    const disk = readFileSync(path.join(root, "data", "assessments.tsv"), "utf8");
    const coreParsed = parseAssessments(disk);
    assert.equal(coreParsed.malformed.length, 0);
    assert.equal(coreParsed.rows.length, 1);
    assert.equal(coreParsed.rows[0].company, "Northwind Robotics");
    assert.equal(coreParsed.rows[0].reportNum, "042");
    assert.equal(coreParsed.rows[0].platform, "CodeSignal Pro");
    assert.equal(coreParsed.rows[0].subject, "Backend Architecture");
    assert.equal(coreParsed.rows[0].threshold, 70);
    assert.equal(coreParsed.rows[0].score, 95);
    assert.equal(coreParsed.rows[0].staleNote, "Clean run");

    const listRes = await getTraining();
    assert.equal(listRes.status, 200);
    const data = await listRes.json();
    assert.equal(data.assessments.length, 1);
    assert.equal(data.assessments[0].company, "Northwind Robotics");
    assert.equal(data.assessments[0].platform, "CodeSignal Pro");
    assert.equal(data.assessments[0].subject, "Backend Architecture");
    assert.equal(data.assessments[0].threshold, 70);
    assert.equal(data.assessments[0].score, 95);
    assert.equal(data.assessments[0].status, "Passed");
    assert.equal(data.assessments[0].staleNote, "Clean run");
  });
});
