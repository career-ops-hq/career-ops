import { test } from "node:test";
import assert from "node:assert/strict";
import { canonStatus } from "../../src/lib/status-alias.mjs";
import { statusToken } from "../../src/lib/pipeline-sankey.mjs";

test("canonStatus passes prototype-named statuses through uppercased", () => {
  assert.equal(canonStatus("constructor"), "CONSTRUCTOR");
  assert.equal(canonStatus("Constructor"), "CONSTRUCTOR");
  assert.equal(canonStatus("__proto__"), "__PROTO__");
});

test("statusToken reads a prototype-named status as a plain token", () => {
  assert.equal(statusToken("constructor"), "CONSTRUCTOR");
  assert.equal(statusToken("__proto__"), "__PROTO__");
});
