import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { test } from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

test("the inbox filters sit above the list, and LinkedIn stays under it", () => {
  const triage = readFileSync(join(root, "src/components/inbox/inbox-triage.tsx"), "utf8");
  const heading = triage.indexOf("ref={listTopRef}");
  const filters = triage.indexOf("<FacetChips");
  const keys = triage.indexOf("j and k move");
  const list = triage.indexOf("<ul");
  const paste = triage.indexOf("<LinkedInPaste");
  assert.ok(heading > 0, "the inbox renders a heading row");
  assert.ok(list > 0, "the inbox renders a list");
  assert.ok(filters > heading, "the filters sit under the heading row");
  assert.ok(keys > filters, "the keyboard hint sits with the filters");
  assert.ok(list > keys, "the list sits under the filters");
  assert.ok(paste > list, "LinkedIn sits under the list");

  const pipeline = readFileSync(join(root, "src/components/pipeline-view.tsx"), "utf8");
  assert.doesNotMatch(pipeline, /LinkedInPaste/);
});

test("the keyboard hint is hidden on phones", () => {
  const triage = readFileSync(join(root, "src/components/inbox/inbox-triage.tsx"), "utf8");
  assert.match(triage, /<p className="[^"]*\bmax-sm:hidden\b[^"]*">\{t\("j and k move\./);
});

test("a filter keeps the batch cap and a way to see more", () => {
  const triage = readFileSync(join(root, "src/components/inbox/inbox-triage.tsx"), "utf8");
  assert.match(triage, /const BATCH = 20;/);
  assert.match(triage, /const capped = !showAll;/);
  assert.doesNotMatch(triage, /const capped = !showAll && !anyFacet;/);
  assert.match(triage, /ordered\.slice\(0, BATCH\)/);
  assert.match(triage, /(?:See all \{ordered\.length\}\{anyFacet \? " matches" : " in inbox"\}|anyFacet \? t\("See all \{n\} matches →", \{ n: ordered\.length \}\) : t\("See all \{n\} in inbox →", \{ n: ordered\.length \}\))/);
  assert.match(triage, /onClick=\{\(\) => setShowAll\(true\)\}/);
  assert.match(triage, /listTopRef\.current\?\.scrollIntoView/);
  assert.match(triage, /setShowAll\(false\)/);
  // Scroll on chip changes only — not on every locQ/kw keystroke.
  assert.match(triage, /}, \[within, sources, seniorities\]\);/);
  assert.doesNotMatch(triage, /}, \[anyFacet, within, sources, seniorities, locQ, kw\]\);/);
});
