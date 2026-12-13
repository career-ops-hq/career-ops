import { test } from "node:test";
import assert from "node:assert/strict";
import { isNodeVersionSupported } from "../../src/lib/diagnostics-domain.mjs";

test("isNodeVersionSupported enforces ^22.13.0 || >=23.4.0 boundaries", () => {
  for (const ok of ["v22.13.0", "v22.14.1", "v23.4.0", "v23.11.0", "v24.0.0"]) {
    assert.equal(isNodeVersionSupported(ok), true, `expected ${ok} to be supported`);
  }
  for (const bad of ["v20.18.0", "v21.7.3", "v22.0.0", "v22.12.0", "v22.12.9", "v23.0.0", "v23.3.9", "invalid"]) {
    assert.equal(isNodeVersionSupported(bad), false, `expected ${bad} to be unsupported`);
  }
});
