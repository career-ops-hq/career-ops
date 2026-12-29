import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scoreLegend } from "../../src/lib/score-claims.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const today = readFileSync(join(root, "components/home/today-dashboard.tsx"), "utf8");

test("the Awaiting your decision list carries the score key built from the shared bands", () => {
  assert.match(today, /import \{ scoreLegend \} from "@\/lib\/score-claims\.mjs"/);
  assert.match(today, /scoreLegend\(\)\.map\(/);
  assert.match(today, /t\("Skip here marks the role Discarded\. Applied records that you sent it\."\)/);
  const bands = scoreLegend();
  assert.ok(bands.length >= 2, "the key lists every band");
  assert.match(bands.at(-1).range, /^below /, "the lowest band reads as a ceiling");
});

test("inverse: the key is not hard-coded to a band list that can drift", () => {
  assert.doesNotMatch(today, /\b4\.5 and up\b/);
});

test("the score key is translated", async () => {
  const messages = readFileSync(join(root, "lib/i18n/nb.mjs"), "utf8");
  for (const key of ["is the fit out of 5 from the evaluation report:", "Skip here marks the role Discarded. Applied records that you sent it.", "Strong apply", "Maybe", "{score} and up", "below {score}"]) {
    assert.ok(messages.includes(`${JSON.stringify(key)}:`), key);
  }
  assert.match(today, /t\(band\.label\)/);
});
