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

  // User clears currency explicitly and edits fullName on first save.
  const clearedSave = buildProfileSavePayload({ ...display, fullName: "Dana Okafor", currency: "" }, baseline);
  assert.deepEqual(clearedSave.payload, {
    candidate: { full_name: "Dana Okafor" },
    compensation: { currency: "", location_flexibility: "remote" },
  });
  // After updating baseline to normalized, unchanged fields are omitted on subsequent saves.
  const secondSave = buildProfileSavePayload(
    { ...clearedSave.normalized, location: "Madrid, ES" },
    clearedSave.normalized,
  );
  assert.deepEqual(secondSave.payload, {
    candidate: { location: "Madrid, ES" },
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

  // Reloading a profile with an explicitly cleared currency preserves "" instead of restoring USD.
  const reloadedCleared = hydrateProfileForm({
    exists: true,
    profile: {
      candidate: { full_name: "Dana Okafor" },
      compensation: { currency: "", location_flexibility: "remote" },
    },
  });
  assert.equal(reloadedCleared.display.currency, "");
  assert.deepEqual(
    buildProfileSavePayload({ ...reloadedCleared.display, location: "Madrid, ES" }, reloadedCleared.baseline).payload,
    { candidate: { location: "Madrid, ES" } },
  );
});

test("parseStructuredProfilePayload validates keys and normalizes list-shaped target_roles cleanly", () => {
  assert.equal(parseStructuredProfilePayload({ narrative: {} }).error, "Unsupported profile key 'narrative'");
  assert.equal(parseStructuredProfilePayload({ candidate: { full_name: 42 } }).error, "Invalid 'candidate.full_name': expected a string");
  assert.match(
    parseStructuredProfilePayload({ target_roles: { primary: ["ML Engineer"], archetypes: null } }).error || "",
    /Unsupported 'target_roles\.archetypes'/,
  );
  assert.deepEqual(
    parseStructuredProfilePayload({
      candidate: { full_name: "Dana" },
      target_roles: ["ML Engineer"],
      compensation: { location_flexibility: "remote" },
    }).proposed,
    {
      candidate: { full_name: "Dana" },
      target_roles: { primary: ["ML Engineer"] },
      compensation: { location_flexibility: "remote" },
    },
  );
  assert.deepEqual(
    parseStructuredProfilePayload({
      target_roles: { primary: ["ML Engineer"] },
    }).proposed,
    {
      target_roles: { primary: ["ML Engineer"] },
    },
  );
});
