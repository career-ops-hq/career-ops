// Every rewrite proposal warning tells the user the CLI could read or change
// files while drafting, whichever check raised it (#9940 review). The route
// joins the warnings with rewriteWarning and the card shows proposalWarningText,
// so the cases run through both; the source checks pin that the two files use them.
//
// Run: node --experimental-strip-types --test tests/lib/cv-studio-proposal-warning.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { proposalWarningText, rewriteWarning } from "../../src/lib/cv-studio/rewrite.mjs";

const FILES = "It could read or change files while drafting this.";
const CLI = "Grok Build CLI cannot be permission-restricted — this agent runs with its default access";
const CONTENT = "This version leaves out 40%.";
const shown = (cliNotice, contentWarning) => proposalWarningText(rewriteWarning(cliNotice, contentWarning));

test("a CLI notice alone is shown with the file-access line", () => {
  assert.equal(shown(CLI, null), `${CLI}. ${FILES}`);
});

test("a content warning alone is shown with the file-access line", () => {
  assert.equal(shown(null, CONTENT), `${CONTENT} ${FILES}`);
});

test("both are shown as sentences, CLI notice first, then the file-access line", () => {
  assert.equal(shown(CLI, CONTENT), `${CLI}. ${CONTENT} ${FILES}`);
});

test("no warning shows nothing", () => {
  assert.equal(rewriteWarning(null, null), null);
  assert.equal(shown(null, null), null);
  assert.equal(shown("", ""), null);
});

test("the route and the card use these helpers", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const card = readFileSync(join(here, "../../src/components/cv-studio/section-card.tsx"), "utf8");
  const route = readFileSync(join(here, "../../src/app/api/cv-studio/[n]/rewrite/route.ts"), "utf8");
  assert.match(route, /const warning = rewriteWarning\(run\.warning, check\.warning\);/);
  assert.match(route, /NextResponse\.json\(\{ text, keywords: [^}]*, warning \}\)/);
  assert.match(card, /\{proposal\.warning && <p role="status"[^>]*>\{proposalWarningText\(proposal\.warning\)\}<\/p>\}/);
});
