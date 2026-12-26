// Parity test for the web's copies of the headless claude grant.
//
// lib/claude-invocation.mjs and lib/worker-capabilities.mjs are the originals:
// lib/websearch-queries.mjs imports them, and the updater ships them to installs
// that have no web/. The web bundle cannot import from the repo root
// (web/next.config.mjs pins the Turbopack root to web/), so it keeps a copy of
// each. They decide which tools a worker gets, so the copies are identical, byte
// for byte. Edit the file in lib/, then copy it across.
//
// Run:  node --test tests/lib/claude-invocation-copy.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

for (const name of ["claude-invocation.mjs", "worker-capabilities.mjs"]) {
  test(`the web copy of ${name} is byte-for-byte the core's`, () => {
    const core = fs.readFileSync(path.join(ROOT, "lib", name));
    const mirror = fs.readFileSync(path.join(ROOT, "web", "src", "lib", name));
    if (core.equals(mirror)) return;
    // Name the first differing line, so the failure says what drifted.
    const coreLines = core.toString("utf8").split("\n");
    const webLines = mirror.toString("utf8").split("\n");
    const at = coreLines.findIndex((line, index) => line !== webLines[index]);
    const line = at === -1 ? Math.min(coreLines.length, webLines.length) : at;
    assert.fail(
      `web/src/lib/${name} has drifted from lib/${name} at line ${line + 1}:\n`
        + `  core: ${JSON.stringify(coreLines[line])}\n  web:  ${JSON.stringify(webLines[line])}\n`
        + `Edit lib/${name}, then copy it over the web file.`,
    );
  });
}
