import { test } from "node:test";
import assert from "node:assert/strict";

import "../helpers/web-ts-alias-loader.mjs";

const { CANONICAL_STATES } = await import("../../src/lib/format.ts");
const { translateStatus } = await import("../../src/lib/i18n/status.ts");

test("translateStatus translates every canonical status via literal t()", () => {
  const seen = [];
  const t = (key) => {
    seen.push(key);
    return `[tr:${key}]`;
  };

  for (const status of CANONICAL_STATES) {
    assert.equal(translateStatus(t, status), `[tr:${status}]`);
  }
  assert.deepEqual(seen, [...CANONICAL_STATES]);
});

test("translateStatus returns non-canonical statuses unchanged without calling t()", () => {
  const seen = [];
  const t = (key) => {
    seen.push(key);
    return `[tr:${key}]`;
  };

  for (const custom of ["", "applied", "Custom", "On Hold", "Unknown Status"]) {
    assert.equal(translateStatus(t, custom), custom);
  }
  assert.deepEqual(seen, []);
});
