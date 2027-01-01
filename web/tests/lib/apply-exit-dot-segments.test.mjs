// resolveReturnPath refuses the Apply page itself so "back" is a real exit.
// A browser resolves dot segments before routing, plain or percent-encoded,
// and treats a backslash as a slash, so "/foo/../apply" and "/%2e%2e/apply"
// reach /apply as surely as "/apply" does.
//
// Run:  node --test tests/lib/apply-exit-dot-segments.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveReturnPath, DEFAULT_RETURN_PATH } from "../../src/lib/apply/exit.mjs";

test("resolveReturnPath: refuses an origin whose dot segments resolve to the Apply page itself", () => {
  for (const from of [
    "/foo/../apply",
    "/./apply",
    "/apply/.",
    "/%2e%2e/apply",
    "/jobs/../apply?from=/jobs/4",
    "/foo/..\\apply",
  ]) {
    const target = resolveReturnPath(from);
    assert.equal(target, DEFAULT_RETURN_PATH, `expected ${from} to be refused`);
  }
});

test("resolveReturnPath: keeps a path whose dot segments resolve somewhere else", () => {
  assert.equal(resolveReturnPath("/jobs/../pipeline"), "/jobs/../pipeline");
  assert.equal(resolveReturnPath("/pipeline/./42?tab=apply#top"), "/pipeline/./42?tab=apply#top");
});
