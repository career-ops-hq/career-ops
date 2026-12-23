import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NB_MESSAGES } from "../../src/lib/i18n/nb.mjs";

const source = readFileSync(new URL("../../src/components/assistant-console.tsx", import.meta.url), "utf8");

test("conversation rename distinguishes write and refresh failures", () => {
  assert.match(source, /throw new ChatHistoryRefreshError/);
  assert.match(source, /if \(!\(error instanceof ChatHistoryRefreshError\)\)/);
});

test("conversation title Enter ignores IME confirmation and blur commits outside editor", () => {
  assert.match(source, /if \(e\.nativeEvent\.isComposing \|\| e\.keyCode === 229\) return;\s+if \(e\.key === "Enter"\)/);
  assert.match(source, /!e\.currentTarget\.contains\(e\.relatedTarget as Node \| null\)/);
  assert.match(source, /titleEditorActive\.current = false/);
});

test("conversation history combobox exposes and navigates its listbox", () => {
  assert.match(source, /aria-controls=\{historyOpen \? historyListId : undefined\}/);
  assert.match(source, /id=\{historyListId\}/);
  assert.match(source, /e\.key === "ArrowDown" \|\| e\.key === "ArrowUp"/);
  assert.match(source, /querySelectorAll<HTMLElement>\('\[role="option"\]'\)/);
});

test("a card's saved result is translated when it is shown, so it follows a language switch", () => {
  assert.match(source, /state: "done", saved: true \}/);
  assert.match(source, /done: part\.saved \? t\("✓ saved"\) : t\("✓ started"\)/);
  assert.equal(NB_MESSAGES["✓ saved"], "✓ lagret");
});

test("a finished save is announced with its summary, once", () => {
  assert.match(source, /if \(previousState\.current === part\.state\) return;\s+previousState\.current = part\.state;\s+setAnnouncement\(part\.saved \? `\$\{part\.summary\} \$\{t\("✓ saved"\)\}` : ""\)/);
  assert.match(source, /<span role="status" className="sr-only">\{announcement\}<\/span>/);
});
