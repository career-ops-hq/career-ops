import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as yaml from "js-yaml";

import { translateStatus } from "../../src/lib/i18n/status.mjs";

const CANONICAL_STATES = yaml
  .load(readFileSync(new URL("../../../templates/states.yml", import.meta.url), "utf8"))
  .states.map((s) => s.label);

test("translateStatus translates every canonical status via literal t()", () => {
  const seen = [];
  const t = (key) => {
    seen.push(key);
    return `[tr:${key}]`;
  };

  for (const status of CANONICAL_STATES) {
    assert.equal(translateStatus(t, status), `[tr:${status}]`);
  }
  assert.deepEqual(seen, CANONICAL_STATES);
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
