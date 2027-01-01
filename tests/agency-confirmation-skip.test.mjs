import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const shared = readFileSync(join(root, "modes/_shared.md"), "utf8");
const start = shared.indexOf("### Agency confirmation handoff");
assert.ok(start >= 0, "agency confirmation handoff section exists");
const next = shared.indexOf("\n### ", start + 1);
const section = shared.slice(start, next === -1 ? shared.length : next);
const tick = String.fromCharCode(96);

test("agency confirmation offers skip", () => {
  assert.match(section, /Offer "skip" as an answer/);
  assert.match(section, /only an explicit "skip" closes the posting/i);
});

test("skip writes a SKIP row with the unconfirmed-agency note and no agency name", () => {
  assert.ok(section.includes("status " + tick + "SKIP" + tick));
  assert.ok(section.includes("note " + tick + "agency was not confirmed" + tick));
  assert.match(section, /no agency name is written/i);
  assert.match(section, /no report or CV is written/i);
});

test("no answer leaves the posting pending", () => {
  assert.match(section, /No answer, silence or ambiguity leaves the posting pending and writes nothing/);
});
