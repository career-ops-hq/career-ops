// The inbox's two zero-token warnings, read from the candidate's own
// config/profile.yml: a posting below the level they target, and a location
// they may not be able to work from.
//
// Run:  node --experimental-strip-types --test tests/lib/inbox-triage-warnings.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { profileAuthorizedRegions, profileTargetSeniority } from "../../src/lib/profile-keywords.mjs";
import { eligibilityFromLocation, seniorityFromTitle } from "../../src/lib/inbox.ts";

// ── profileTargetSeniority ───────────────────────────────────────────────────

test("target seniority is the least senior level the profile names", () => {
  const profile = {
    target_roles: {
      primary: ["Senior Backend Engineer"],
      archetypes: [
        { name: "Platform", level: "Staff" },
        { name: "Payments", level: "Senior" },
      ],
    },
  };
  assert.equal(profileTargetSeniority(profile), "senior");
});

test("one phrase naming two levels keeps the less senior one", () => {
  assert.equal(profileTargetSeniority({ target_roles: { archetypes: [{ level: "Mid-Senior" }] } }), "mid");
  assert.equal(profileTargetSeniority({ target_roles: { archetypes: [{ level: "Senior/Staff" }] } }), "senior");
});

test("a mid-level seeker gets a mid boundary, not a hardcoded senior one", () => {
  assert.equal(profileTargetSeniority({ target_roles: { primary: ["Intermediate Developer"] } }), "mid");
});

test("no target level means no boundary, so the warning never fires", () => {
  assert.equal(profileTargetSeniority(null), null);
  assert.equal(profileTargetSeniority({}), null);
  assert.equal(profileTargetSeniority({ target_roles: { primary: ["Backend Engineer"] } }), null);
  assert.equal(profileTargetSeniority({ target_roles: "Senior" }), null);
});

test("profile and title read level words from one table", () => {
  // `intermediate` used to be known only to the profile side. The title side
  // must map it to the same level, or the comparison mixes two scales.
  assert.equal(seniorityFromTitle("Intermediate Analyst"), "mid");
  assert.equal(profileTargetSeniority({ target_roles: { primary: ["Intermediate Analyst"] } }), "mid");
  // A plain IC title is still mid on the title side, unchanged by the shared table.
  assert.equal(seniorityFromTitle("Backend Engineer"), "mid");
  assert.equal(seniorityFromTitle("Junior/Mid Developer"), "junior");
});

// ── profileAuthorizedRegions ─────────────────────────────────────────────────

test("authorized regions are authorized_in plus country, trimmed, lowercased, de-duplicated", () => {
  const profile = { location: { country: "Brazil", authorized_in: [" Brazil ", "LATAM", "", 7] } };
  assert.deepEqual(profileAuthorizedRegions(profile), ["brazil", "latam"]);
  assert.deepEqual(profileAuthorizedRegions({}), []);
  assert.deepEqual(profileAuthorizedRegions({ location: "Brazil" }), []);
});

// ── eligibilityFromLocation ──────────────────────────────────────────────────

test("a short region code only matches as a whole name", () => {
  assert.equal(eligibilityFromLocation("Remote - US", ["us"]), "ok");
  assert.equal(eligibilityFromLocation("Moscow, Russia", ["us"]), "warn");
  assert.equal(eligibilityFromLocation("Kyiv, Ukraine", ["uk"]), "warn");
});

test("worldwide remote is eligible for anyone; 'anywhere in X' is scoped to X", () => {
  assert.equal(eligibilityFromLocation("Remote (Worldwide)", ["brazil"]), "ok");
  assert.equal(eligibilityFromLocation("Anywhere in France", ["brazil"]), "warn");
  assert.equal(eligibilityFromLocation("Anywhere in the world", ["brazil"]), "ok");
});

test("no warning without something to judge", () => {
  assert.equal(eligibilityFromLocation("Remote", ["brazil"]), null);
  assert.equal(eligibilityFromLocation("Berlin, Germany", []), null);
  assert.equal(eligibilityFromLocation(undefined, ["brazil"]), null);
});
