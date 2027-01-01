import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { test } from "node:test";
import { NB_MESSAGES } from "../../src/lib/i18n/nb.mjs";

const src = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../src/components/home/decision-card.tsx"),
  "utf8",
);

test("Today primary action opens the report, not Mark applied", () => {
  const primary = src.indexOf('href={`/pipeline/${app.n}`}');
  const mark = src.indexOf('setStatus("Applied")');
  assert.notEqual(primary, -1);
  assert.notEqual(mark, -1);
  assert.ok(primary < mark, "report link must come before the Applied writer");
  // The label is either literal or routed through the UI translator (t("Review")).
  assert.match(src, />\s*(?:Review|\{t\("Review"\)\})\s*</);
});

test("the decision line says it is the report's call, not a button", () => {
  assert.match(src, /\{t\("Report's call:"\)\} <span className=\{cn\("font-medium", DECISION_TONE\[reason\.decision\]/);
  assert.ok(NB_MESSAGES["Report's call:"], "the label has a Norwegian translation");
});

test("Applied asks before it writes", () => {
  const ask = src.indexOf('appliedWriteAllowed({ status: "Applied", confirmed: false })');
  const yes = src.indexOf('appliedWriteAllowed({ status: "Applied", confirmed: true })');
  const write = src.indexOf('void setStatus("Applied")');
  assert.ok(ask !== -1 && yes !== -1 && write !== -1);
  assert.ok(ask < yes && yes < write, "the first click asks; only the yes path writes");
  assert.match(src, /setAskApplied\(true\)/);
});
