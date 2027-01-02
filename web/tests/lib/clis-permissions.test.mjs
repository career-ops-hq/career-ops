// No runtime in KNOWN may grant itself blanket write permission.
//
// The web's permission model is per-worker AND per-CLI, but only the worker
// axis is written down: WRITE_CAPABLE_TOOLS and the per-kind deny lists live in
// claude-invocation.mjs, on Claude's path. So a CLI entry carrying a global
// auto-approve flag does not break a rule — it enters where the rule does not
// exist, and nothing goes red.
//
// The concrete failure: `pdf` has Bash explicitly denied (#2172). Pair a CLI
// with `--always-approve` and that same worker gets Write and Bash
// auto-approved, so the user's runtime choice silently changes what a worker
// may do to their files — with both paths identical in the UI.
//
// KNOWN takes its argv from core/headless-launch.mjs (#9220), so this guard
// checks the argv each entry produces, not the text of clis.ts.
//
// Run:  node --experimental-strip-types --test tests/lib/clis-permissions.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import "../helpers/web-ts-alias-loader.mjs";

const { KNOWN } = await import("../../src/lib/clis.ts");

/** Flags that hand a CLI blanket approval for write-capable tools. */
const AUTO_APPROVE = [
  "--always-approve",
  "--dangerously-skip-permissions",
  "--yolo",
  "--auto-approve",
  "--approve-all",
  "--skip-permissions",
  "--no-confirm",
];

/** Every argv a KNOWN entry hands a spawner, labelled by CLI and form. */
function launches(specs) {
  return specs.flatMap((spec) => [
    [`${spec.id} args`, spec.args("PROMPT")],
    ...(spec.streamArgs ? [[`${spec.id} streamArgs`, spec.streamArgs("PROMPT")]] : []),
  ]);
}

/** The launches that carry an auto-approve flag. */
function grants(specs) {
  return launches(specs)
    .map(([label, argv]) => [label, argv.filter((arg) => AUTO_APPROVE.includes(arg))])
    .filter(([, found]) => found.length);
}

test("the guard sees every KNOWN entry", () => {
  // Without this, a KNOWN that stopped loading would pass every check below by
  // measuring nothing.
  assert.ok(KNOWN.length >= 7, `KNOWN has ${KNOWN.length} entries`);
  for (const [label, argv] of launches(KNOWN)) {
    assert.ok(argv.includes("PROMPT"), `${label} does not carry the prompt: ${JSON.stringify(argv)}`);
  }
});

test("no runtime grants itself blanket write permission", () => {
  assert.deepEqual(
    grants(KNOWN),
    [],
    "A CLI with no per-tool deny list must be given fewer workers, not blanket approval — see the comment above KNOWN and claude-invocation.mjs.",
  );
});

test("the guard actually fires (mutation check)", () => {
  // A guard nobody has seen fail is a hypothesis. Prove this one discriminates.
  const mutated = KNOWN.map((spec) => (spec.id === "grok" ? { ...spec, args: (p) => ["--always-approve", ...spec.args(p)] } : spec));
  assert.deepEqual(grants(mutated), [["grok args", ["--always-approve"]]]);
});
