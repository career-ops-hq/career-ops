import test from "node:test";
import assert from "node:assert/strict";
import { exploreFilterFromProfile, exploreLocationClause } from "../../src/lib/explore-location-filter.mjs";

test("the default and any unreadable profile stay flexible", () => {
  assert.equal(exploreFilterFromProfile(null), "flexible");
  assert.equal(exploreFilterFromProfile({}), "flexible");
  assert.equal(exploreFilterFromProfile({ location: {} }), "flexible");
  assert.equal(exploreFilterFromProfile({ location: { explore_filter: "flexible" } }), "flexible");
  assert.equal(exploreFilterFromProfile({ location: { explore_filter: 3 } }), "flexible");
  assert.equal(exploreFilterFromProfile({ location: { explore_filter: "other" } }), "flexible");
});

test("strict is read case-insensitively", () => {
  assert.equal(exploreFilterFromProfile({ location: { explore_filter: "strict" } }), "strict");
  assert.equal(exploreFilterFromProfile({ location: { explore_filter: " Strict " } }), "strict");
});

test("only strict adds a prompt clause", () => {
  assert.equal(exploreLocationClause("flexible"), "");
  assert.match(exploreLocationClause("strict"), /HARD PRE-FILTER/);
  assert.match(exploreLocationClause("strict"), /genuinely ambiguous/);
});
