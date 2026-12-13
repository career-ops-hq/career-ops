import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import "../helpers/web-ts-alias-loader.mjs";

const { GET: getProfile, POST: updateProfile } = await import("../../src/app/api/profile/route.ts");

async function withFixture(source, fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-profile-structured-"));
  const code = mkdtempSync(path.join(tmpdir(), "career-ops-profile-structured-code-"));
  const config = path.join(root, "config");
  const file = path.join(config, "profile.yml");
  mkdirSync(config);
  mkdirSync(path.join(code, "config"));
  writeFileSync(path.join(code, "config", "profile.example.yml"), "candidate:\n  full_name: Template\ncompensation:\n  currency: USD\n");
  if (source !== undefined) writeFileSync(file, source);
  const previous = {
    root: process.env.CAREER_OPS_ROOT,
    code: process.env.CAREER_OPS_CODE_ROOT,
    profile: process.env.CAREER_OPS_PROFILE,
  };
  delete process.env.CAREER_OPS_PROFILE;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = code;
  try {
    await fn({ root, config, file });
  } finally {
    if (previous.root === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previous.root;
    if (previous.code === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = previous.code;
    if (previous.profile === undefined) delete process.env.CAREER_OPS_PROFILE;
    else process.env.CAREER_OPS_PROFILE = previous.profile;
    rmSync(root, { recursive: true, force: true });
    rmSync(code, { recursive: true, force: true });
  }
}

function postJson(payload) {
  return updateProfile(
    new Request("http://fixture.invalid/api/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  );
}

test("GET /api/profile handles missing, valid, and malformed files", async () => {
  await withFixture(undefined, async () => {
    const res = await getProfile();
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { exists: false, profile: null });
  });

  await withFixture("candidate:\n  full_name: Jane Doe\n", async () => {
    const res = await getProfile();
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.exists, true);
    assert.equal(data.profile.candidate.full_name, "Jane Doe");
  });

  await withFixture("candidate: [broken\n", async () => {
    const res = await getProfile();
    assert.equal(res.status, 500);
  });
});

test("POST /api/profile flat string location maps to candidate.location", async () => {
  const source = "candidate:\n  full_name: Jane Doe\n  location: London\ncompensation:\n  currency: GBP\n";
  await withFixture(source, async () => {
    const res = await postJson({ location: "Bristol, UK" });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.profile.candidate.location, "Bristol, UK");
    assert.equal(data.profile.location, undefined);
  });
});

test("POST /api/profile rejects null and invalid structured field types with 400", async () => {
  const source = "candidate:\n  full_name: Jane Doe\ncompensation:\n  currency: USD\n";
  await withFixture(source, async ({ file }) => {
    for (const badPayload of [
      { candidate: null },
      { candidate: { phone: 12345 } },
      { candidate: { full_name: 42 } },
      { compensation: null },
      { compensation: { currency: 99 } },
      { candidate: "invalid string" },
      { compensation: 12345 },
      { target_roles: "not-a-list-or-map" },
      { target_roles: { primary: [42] } },
      { location: null },
      { narrative: { headline: "Should not be accepted" } },
      { scan: { max: 5 } },
      { proof_points: ["Point"] },
      { dealbreakers: ["None"] },
      { followup_cadence: { first_nudge_days: 7 } },
      { language: "en" },
      { candidate: { full_name: "Jane" }, narrative: { headline: "extra" } },
    ]) {
      const res = await postJson(badPayload);
      assert.equal(res.status, 400, JSON.stringify(badPayload));
    }
    assert.equal(readFileSync(file, "utf8"), source);
  });
});

test("POST /api/profile structured updates preserve YAML comments and allow clearing optional fields", async () => {
  const source = [
    "# User profile comments must survive",
    "candidate:",
    "  full_name: Jane Doe",
    "  email: jane@example.com",
    "  location: London",
    "compensation:",
    "  currency: USD",
    "  target_range: 150-180",
    "",
  ].join("\n");

  await withFixture(source, async ({ file }) => {
    const res = await postJson({ candidate: { full_name: "Jane Smith", email: "" } });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.profile.candidate.full_name, "Jane Smith");
    assert.equal(data.profile.candidate.email, "");
    assert.equal(data.profile.candidate.location, "London");

    const written = readFileSync(file, "utf8");
    assert.match(written, /# User profile comments must survive/);
  });
});
