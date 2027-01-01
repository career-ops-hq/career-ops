// An evaluate run recorded `posted: <day>` in the tracker note from the scan's
// first_seen day whenever the inbox row had no posting date, so a posting
// found today read as posted today. The run now passes only a recorded posting
// date; an unknown date stays unknown.
//
// Run from web/: node --experimental-strip-types --test tests/lib/run-route-posted-not-found.test.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const route = readFileSync(join(here, "../../src/app/api/run/route.ts"), "utf8");

test("the run route never derives a posting date from the scan's first_seen", () => {
  assert.doesNotMatch(route, /readScanDates/);
});

test("the run route still reads the recorded inbox posting date", () => {
  assert.match(route, /readInbox\(\)\.find\(\(j\) => j\.url === input\)\?\.postedAt/);
});
