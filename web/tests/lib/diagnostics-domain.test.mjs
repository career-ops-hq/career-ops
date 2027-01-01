import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NODE_SUPPORT_RANGE, isNodeVersionSupported } from "../../src/lib/diagnostics-domain.mjs";
import { NODE_ENGINES, nodeFloor } from "../../../lib/node-floor.mjs";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("diagnostics-domain range and version checks match lib/node-floor.mjs across boundaries and prereleases", () => {
  const pkg = JSON.parse(readFileSync(path.join(WEB_ROOT, "package.json"), "utf8"));
  assert.equal(NODE_SUPPORT_RANGE, NODE_ENGINES);
  assert.equal(NODE_SUPPORT_RANGE, pkg.engines.node);

  const cases = [
    ["v20.18.0", false],
    ["v21.7.3", false],
    ["v22.0.0", false],
    ["v22.12.0", false],
    ["v22.12.9", false],
    ["v22.18.9", false],
    ["v22.19.0-rc.1", false],
    ["v22.19.0", true],
    ["v22.20.0-rc.1", true],
    ["v22.20.1", true],
    ["v23.0.0", false],
    ["v23.3.9", false],
    ["v23.4.0-rc.1", false],
    ["v23.4.0", true],
    ["v23.5.0-rc.1", true],
    ["v23.11.0", true],
    ["v24.0.0", true],
    ["invalid", false],
  ];

  for (const [ver, expected] of cases) {
    assert.equal(isNodeVersionSupported(ver), expected, `expected ${ver} -> ${expected}`);
    assert.equal(isNodeVersionSupported(ver), nodeFloor(ver).pass, `parity mismatch vs nodeFloor for ${ver}`);
  }
});
