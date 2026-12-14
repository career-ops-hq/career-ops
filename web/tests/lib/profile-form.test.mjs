import { test } from "node:test";
import assert from "node:assert/strict";
import { buildProfileSavePayload, hydrateProfileForm } from "../../src/lib/profile-form.mjs";
import { parseStructuredProfilePayload } from "../../src/lib/profile-patch.mjs";

test("hydrateProfileForm + buildProfileSavePayload persists displayed defaults when creating first profile", () => {
  const { profileExists, display, baseline } = hydrateProfileForm({ exists: false, profile: null });
  assert.equal(profileExists, false);
  assert.equal(display.currency, "USD");
  assert.equal(display.locationFlexibility, "remote");
  assert.equal(baseline.currency, "");
  assert.equal(baseline.locationFlexibility, "");

  // User edits only fullName and clicks Save.
  const { payload } = buildProfileSavePayload({ ...display, fullName: "Dana Okafor" }, baseline);
  assert.deepEqual(payload, {
    candidate: { full_name: "Dana Okafor" },
    compensation: { currency: "USD", location_flexibility: "remote" },
  });
});

test("hydrateProfileForm + buildProfileSavePayload omits unchanged fields on existing profile", () => {
  const { profileExists, display, baseline } = hydrateProfileForm({
    exists: true,
    profile: {
      candidate: { full_name: "Dana Okafor", email: "dana@example.com" },
      target_roles: { primary: ["Staff Engineer"] },
      compensation: { currency: "EUR", target_range: "120k-150k", location_flexibility: "hybrid" },
    },
  });
  assert.equal(profileExists, true);
  assert.equal(display.locationFlexibility, "hybrid");

  const { payload } = buildProfileSavePayload({ ...display, location: "Berlin, DE" }, baseline);
  assert.deepEqual(payload, {
    candidate: { location: "Berlin, DE" },
  });
});

test("parseStructuredProfilePayload validates keys and field types cleanly", () => {
  assert.equal(parseStructuredProfilePayload({ narrative: {} }).error, "Unsupported profile key 'narrative'");
  assert.equal(parseStructuredProfilePayload({ candidate: { full_name: 42 } }).error, "Invalid 'candidate.full_name': expected a string");
  assert.deepEqual(
    parseStructuredProfilePayload({
      candidate: { full_name: "Dana" },
      target_roles: { primary: ["ML Engineer"] },
      compensation: { location_flexibility: "remote" },
    }).proposed,
    {
      candidate: { full_name: "Dana" },
      target_roles: { primary: ["ML Engineer"] },
      compensation: { location_flexibility: "remote" },
    },
  );
});
