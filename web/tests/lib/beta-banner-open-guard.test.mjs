// Clicking "Report a bug" more than once while the first open was still
// collecting made the dialog come back after the user closed it: every click
// started its own openReport(), and the extra one called setOpen(true) again
// once collect() resolved (#9723). These read the source the page ships, so a
// rewrite that drops the single-flight guard fails here.
//
// Run: node --test tests/lib/beta-banner-open-guard.test.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = join(dirname(fileURLToPath(import.meta.url)), "../../src");
const banner = readFileSync(join(src, "components/beta/beta-banner.tsx"), "utf8");

test("only one Report a bug open is in flight at a time", () => {
  const start = banner.indexOf("const openReport");
  assert.ok(start >= 0, "the banner still has an openReport");
  const openReport = banner.slice(start, banner.indexOf("if (!meta) return null;"));
  const guardAt = openReport.indexOf("if (openingRef.current) return;");
  const collectAt = openReport.indexOf("await collect()");
  assert.ok(guardAt >= 0, "the pending guard is checked");
  assert.ok(collectAt > guardAt, "the guard runs before collect()");
  assert.match(openReport, /openingRef\.current = true;/);
  // Released in a finally, so a failed collect() cannot leave the pill dead —
  // the ref AND the busy state the pill reads.
  assert.match(openReport, /finally\s*\{[\s\S]*openingRef\.current = false;[\s\S]*setOpening\(false\);/);
  assert.equal(openReport.split("setOpen(true)").length - 1, 1, "one open path, one setOpen(true)");
});

test("the pill shows the pending open instead of looking inert", () => {
  assert.match(banner, /const \[opening, setOpening\] = useState\(false\);/);
  const button = banner.slice(banner.indexOf("<button onClick={openReport}"), banner.indexOf("</aside>"));
  // Not `disabled`: a disabled opener is blurred the moment it turns disabled, so
  // the dialog captures <body> as the element to restore focus to and closing it
  // drops focus instead of returning it to "Report a bug" (#9729).
  assert.doesNotMatch(button, /disabled=\{opening\}/);
  assert.match(button, /aria-disabled=\{opening \|\| undefined\}/);
  assert.match(button, /aria-busy=\{opening \|\| undefined\}/);
  assert.match(button, /opening \? <Loader2/);
  // Spinner respects prefers-reduced-motion, as the other spinners do.
  assert.match(button, /motion-safe:animate-spin/);
});
