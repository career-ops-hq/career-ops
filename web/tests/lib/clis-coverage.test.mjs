// Every CLI with a documented headless invocation must be selectable in the web UI.
//
// This guards the drift that let Grok Build CLI go missing: it was wired into
// lib/agent-cli.mjs (AGENT_CLIS), the scaffolder, docs/SUPPORTED_CLIS.md, the README
// and .grok/skills/, yet KNOWN in web/src/lib/clis.ts never listed it — so the
// web UI silently could not run on it. Nothing tied the two lists together.
//
// KNOWN is read by value: its binaries and argv come from
// core/headless-launch.mjs (#9220), so the text of clis.ts no longer names them.
//
// Run:  node --experimental-strip-types --test tests/lib/clis-coverage.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SUPPORTED_MD = join(WEB, "..", "docs", "SUPPORTED_CLIS.md");
const { KNOWN } = await import("../../src/lib/clis.ts");

/** Binaries KNOWN can spawn. */
function knownBins(specs) {
  return new Set(specs.map((spec) => spec.bin));
}

/** @param {string} id */
const entry = (id) => KNOWN.find((spec) => spec.id === id);

/** Binaries docs/SUPPORTED_CLIS.md promises work headlessly. A CLI documented
 *  as interactive-only (Cursor) is correctly absent from KNOWN — the web
 *  UI drives workers headlessly and has nothing to offer them. */
function documentedHeadlessBins(md) {
  return new Set([...md.matchAll(/Headless\/Batch:\s*`([A-Za-z0-9_-]+)/g)].map((m) => m[1]));
}

const md = readFileSync(SUPPORTED_MD, "utf8");

test("the fixtures this guard reads still look like themselves", () => {
  // If KNOWN stops loading or the docs table outgrows its regex, the checks below would
  // pass vacuously over empty sets. Fail loudly instead.
  assert.ok(knownBins(KNOWN).size >= 7, "KNOWN parsed as near-empty — has clis.ts changed shape?");
  assert.ok(documentedHeadlessBins(md).size >= 5, "no headless rows parsed — has the docs table changed shape?");
});

test("every documented headless CLI is selectable in the web UI", () => {
  const known = knownBins(KNOWN);
  const missing = [...documentedHeadlessBins(md)].filter((bin) => !known.has(bin));
  assert.deepEqual(missing, [], `documented headless but absent from KNOWN in clis.ts: ${missing.join(", ")}`);
});

test("Hermes Agent is wired up with one-shot args", () => {
  assert.ok(entry("hermes"), "KNOWN is missing the hermes entry");
  assert.equal(entry("hermes").bin, "hermes", "the hermes entry must spawn the `hermes` binary");
  assert.deepEqual(entry("hermes").args("p"), ["chat", "-q", "p", "--oneshot", "-Q", "--no-restore-cwd"], "Hermes must use non-resuming quiet one-shot mode");
});

test("Grok Build CLI is wired up", () => {
  // The regression that motivated this file. Named explicitly so a future
  // reshuffle of the docs table can't quietly drop coverage for it.
  assert.ok(entry("grok"), "KNOWN is missing the grok entry");
  assert.equal(entry("grok").bin, "grok", "the grok entry must spawn the `grok` binary");
});

test("Kimi Code CLI is wired up and documented", () => {
  assert.ok(entry("kimi"), "KNOWN is missing the kimi entry");
  assert.equal(entry("kimi").bin, "kimi", "the kimi entry must spawn the `kimi` binary");
  assert.match(md, /\| Kimi Code CLI \|[^\n]*`kimi -p/, "docs/SUPPORTED_CLIS.md must document the kimi -p invocation");
});

test("no CLI is listed twice", () => {
  const ids = KNOWN.map((spec) => spec.id);
  assert.equal(new Set(ids).size, ids.length, `duplicate id in KNOWN: ${ids.join(", ")}`);
});
