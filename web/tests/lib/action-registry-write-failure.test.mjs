import assert from "node:assert/strict";
import test from "node:test";

import "../helpers/web-ts-alias-loader.mjs";

const { dispatch } = await import("../../src/app/actions/registry.ts");

// File writes return a `failure` promise with their DoneInfo so the console
// can report the outcome on the confirmation that started the write.
const TARGETS_FILLED = { failure: null, filled: { titles: true, locations: true } };
const TARGETS_KEPT = { failure: null, filled: { titles: false, locations: false } };

function context({ profile = null, portals = null, fill = TARGETS_FILLED } = {}) {
  const calls = [];
  return {
    calls,
    ctx: {
      push() {}, replace() {}, startJob() { return "job-1"; }, inbox: [], applications: [], jobForUrl() {},
      rememberFact() {}, writeStatus() {}, setApplyField() {}, startApply() {},
      writeProfile: async (patch) => { calls.push(["profile", patch]); return profile; },
      writePortals: async (roles, location) => { calls.push(["portals", roles, location]); return portals; },
      fillPortals: async (roles, location) => { calls.push(["fill", roles, location]); return fill; },
    },
  };
}

test("a saved profile and scan targets settle failure to null", async () => {
  const { ctx, calls } = context();
  const result = dispatch("setProfile", { roles: ["Engineer"], location: "Berlin" }, ctx);
  assert.equal(result.status, "confirm");
  const info = result.run();
  assert.equal(await info.failure, null);
  // Never through writePortals, which replaces what the user has saved.
  assert.deepEqual(calls.map((c) => c[0]), ["profile", "fill"]);
  assert.deepEqual(calls[1], ["fill", ["Engineer"], ["Berlin"]]);
});

test("the profile card says what happens to scan targets before the click", () => {
  const { ctx } = context();
  const summary = (args) => dispatch("setProfile", args, ctx).summary;
  assert.equal(
    summary({ roles: ["Engineer"], location: "Berlin" }),
    "Save your profile? (roles: Engineer · in Berlin) If you have no job titles of your own set for scans yet, scans will look for these roles, and in this location if you have saved none. Titles and locations you already have stay as they are.",
  );
  assert.equal(
    summary({ roles: ["Engineer"] }),
    "Save your profile? (roles: Engineer) If you have no job titles of your own set for scans yet, scans will look for these roles. Titles and locations you already have stay as they are.",
  );
  // No roles, so scan targets are not written and there is nothing to say.
  assert.equal(summary({ location: "Berlin" }), "Save your profile? (in Berlin)");
});

test("the profile card says what happened to scan targets after the click", async () => {
  const saved = "Profile saved — your matches will sharpen.";
  for (const [fill, args, expected] of [
    [TARGETS_KEPT, { roles: ["Engineer"], location: "Berlin" }, `${saved} The scan targets you already had were not changed.`],
    [TARGETS_FILLED, { roles: ["Engineer", "Analyst"], location: "Berlin" }, `${saved} Scans now look for: Engineer, Analyst. Location: Berlin.`],
    [{ failure: null, filled: { titles: true, locations: false } }, { roles: ["Engineer"], location: "Berlin" }, `${saved} Scans now look for: Engineer. The scan locations you already had were not changed.`],
    [{ failure: null, filled: { titles: true, locations: false } }, { roles: ["Engineer"] }, `${saved} Scans now look for: Engineer.`],
    [TARGETS_FILLED, { location: "Berlin" }, saved],
  ]) {
    const info = dispatch("setProfile", args, context({ fill }).ctx).run();
    assert.equal(await info.failure, null);
    assert.equal(info.savedNote(), expected);
  }
});

test("either setProfile write failing is reported on its confirmation", async () => {
  const { ctx } = context({ fill: { failure: "Your scan targets were NOT saved: write failed." } });
  const info = dispatch("setProfile", { roles: ["Engineer"] }, ctx).run();
  assert.equal(await info.failure, "Your profile was saved. Your scan targets were NOT saved: write failed.");

  const profileOnly = context({ profile: "Your profile was NOT saved: HTTP 500." });
  assert.equal(
    await dispatch("setProfile", { roles: ["Engineer"] }, profileOnly.ctx).run().failure,
    "Your profile was NOT saved: HTTP 500. Scans now look for: Engineer.",
  );
  const profileOnlyKept = context({ profile: "Your profile was NOT saved: HTTP 500.", fill: TARGETS_KEPT });
  assert.equal(
    await dispatch("setProfile", { roles: ["Engineer"] }, profileOnlyKept.ctx).run().failure,
    "Your profile was NOT saved: HTTP 500. The scan targets you already had were not changed.",
  );
  // No roles, so no scan-target write: nothing to report as saved alongside.
  assert.equal(
    await dispatch("setProfile", { location: "Berlin" }, profileOnly.ctx).run().failure,
    "Your profile was NOT saved: HTTP 500.",
  );

  const both = context({ profile: "Your profile was NOT saved: HTTP 409.", fill: { failure: "Your scan targets were NOT saved: HTTP 409." } });
  const reason = await dispatch("setProfile", { roles: ["Engineer"] }, both.ctx).run().failure;
  assert.equal(reason, "Your profile was NOT saved: HTTP 409. Your scan targets were NOT saved: HTTP 409.");
});

test("setPortals hands back the scan-target write's own failure", async () => {
  const { ctx, calls } = context({ portals: "Your scan targets were NOT saved: portals.yml contains invalid YAML." });
  const info = dispatch("setPortals", { roles: ["Engineer"] }, ctx).run();
  assert.equal(await info.failure, "Your scan targets were NOT saved: portals.yml contains invalid YAML.");
  assert.deepEqual(calls, [["portals", ["Engineer"], undefined]]);
});

test("setPersonalization waits for the confirmed write's result", async () => {
  const { ctx } = context();
  const failure = "Your personalization was NOT saved: the profile changed.";
  ctx.writePersonalization = async () => failure;
  const result = dispatch("setPersonalization", { compTargets: "Example preference" }, ctx);
  assert.equal(result.status, "confirm");
  assert.equal(await result.run().failure, failure);
});
