import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import "../helpers/web-ts-alias-loader.mjs";

const { POST: postCoverLetter } = await import("../../src/app/api/cover-letter/route.ts");
const { POST: postEmail } = await import("../../src/app/api/email/route.ts");

async function withProfile(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-cover-email-"));
  mkdirSync(path.join(root, "config"), { recursive: true });
  writeFileSync(
    path.join(root, "config", "profile.yml"),
    "company_name: Wrong Name\ncandidate:\n  full_name: Jane Candidate\n  email: jane@example.invalid\n",
    "utf8",
  );
  const prevRoot = process.env.CAREER_OPS_ROOT;
  const prevProfile = process.env.CAREER_OPS_PROFILE;
  process.env.CAREER_OPS_ROOT = root;
  delete process.env.CAREER_OPS_PROFILE;
  try {
    await fn();
  } finally {
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prevRoot;
    if (prevProfile !== undefined) process.env.CAREER_OPS_PROFILE = prevProfile;
    rmSync(root, { recursive: true, force: true });
  }
}

test("cover-letter POST never invents achievements when impactPoints, approach, or motivation are empty", async () => {
  await withProfile(async () => {
    const res = await postCoverLetter(
      new Request("http://fixture.invalid/api/cover-letter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ company: "Acme", role: "Staff Engineer" }),
      }),
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.match(data.draft, /Jane Candidate/);
    assert.match(data.draft, /jane@example\.invalid/);
    assert.doesNotMatch(data.draft, /Architected high-throughput services/);
    assert.doesNotMatch(data.draft, /Fostered collaborative engineering practices/);
    assert.doesNotMatch(data.draft, /impressed by your engineering standards/);
    assert.doesNotMatch(data.draft, /Wrong Name/);
  });
});

test("cover-letter POST includes user-supplied impactPoints and approach verbatim", async () => {
  await withProfile(async () => {
    const res = await postCoverLetter(
      new Request("http://fixture.invalid/api/cover-letter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          company: "Acme",
          role: "Staff Engineer",
          impactPoints: "Reduced p99 latency by 42% across billing APIs",
          approach: "Pair-programmed onboarding docs with 4 teams",
        }),
      }),
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.match(data.draft, /- Reduced p99 latency by 42% across billing APIs/);
    assert.match(data.draft, /- Pair-programmed onboarding docs with 4 teams/);
  });
});

test("email POST never invents fitPoints when empty and rejects non-object JSON", async () => {
  await withProfile(async () => {
    const badRes = await postEmail(
      new Request("http://fixture.invalid/api/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "null",
      }),
    );
    assert.equal(badRes.status, 400);

    const emptyRes = await postEmail(
      new Request("http://fixture.invalid/api/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "recruiter-app", company: "Acme", role: "Engineer" }),
      }),
    );
    assert.equal(emptyRes.status, 200);
    const emptyData = await emptyRes.json();
    assert.match(emptyData.subject, /Jane Candidate/);
    assert.doesNotMatch(emptyData.body, /Extensive background delivering scalable architectures/);
    assert.doesNotMatch(emptyData.body, /Proven track record in rapid execution/);

    const filledRes = await postEmail(
      new Request("http://fixture.invalid/api/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "recruiter-app",
          company: "Acme",
          role: "Engineer",
          fitPoints: "Built TypeScript SDKs shipped to 12k developers",
        }),
      }),
    );
    assert.equal(filledRes.status, 200);
    const filledData = await filledRes.json();
    assert.match(filledData.body, /- Built TypeScript SDKs shipped to 12k developers/);
  });
});

test("cover-letter and email POST return 500 on broken profile.yml and use fallback when profile is missing", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-cover-email-err-"));
  const prevRoot = process.env.CAREER_OPS_ROOT;
  const prevProfile = process.env.CAREER_OPS_PROFILE;
  process.env.CAREER_OPS_ROOT = root;
  delete process.env.CAREER_OPS_PROFILE;
  try {
    const missingRes = await postEmail(
      new Request("http://fixture.invalid/api/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "followup", company: "Acme", role: "Engineer" }),
      }),
    );
    assert.equal(missingRes.status, 200);
    assert.match((await missingRes.json()).subject, /Candidate/);

    mkdirSync(path.join(root, "config"), { recursive: true });
    writeFileSync(path.join(root, "config", "profile.yml"), "candidate: [broken", "utf8");
    const brokenCoverRes = await postCoverLetter(
      new Request("http://fixture.invalid/api/cover-letter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ company: "Acme", role: "Engineer" }),
      }),
    );
    assert.equal(brokenCoverRes.status, 500);

    const brokenEmailRes = await postEmail(
      new Request("http://fixture.invalid/api/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "followup", company: "Acme", role: "Engineer" }),
      }),
    );
    assert.equal(brokenEmailRes.status, 500);
  } finally {
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prevRoot;
    if (prevProfile !== undefined) process.env.CAREER_OPS_PROFILE = prevProfile;
    rmSync(root, { recursive: true, force: true });
  }
});
