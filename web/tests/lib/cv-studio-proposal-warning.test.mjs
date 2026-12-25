// Every rewrite proposal warning tells the user the CLI could read or change
// files while drafting, whichever check raised it (#9940 review).
//
// Run: node --experimental-strip-types --test tests/lib/cv-studio-proposal-warning.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const card = readFileSync(join(here, "../../src/components/cv-studio/section-card.tsx"), "utf8");
const route = readFileSync(join(here, "../../src/app/api/cv-studio/[n]/rewrite/route.ts"), "utf8");

test("the proposal shows one warning, followed by the file-access line", () => {
  assert.match(card, /\{proposal\.warning && <p role="status"[^>]*>\{proposal\.warning\}\. It could read or change files while drafting this\.<\/p>\}/);
  assert.doesNotMatch(card, /proposal\.notice/);
});

test("the route sends the CLI notice and the content warnings as that one warning", () => {
  assert.match(route, /const warning = \[run\.warning, check\.warning\]\.filter\(\(item\) => item\)\.join\(" "\) \|\| null;/);
  assert.match(route, /NextResponse\.json\(\{ text, keywords: [^}]*, warning \}\)/);
});
