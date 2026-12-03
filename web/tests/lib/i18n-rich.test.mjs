import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { applyRichParts } from "../../src/lib/i18n/rich-core.mjs";
import { makeT } from "../../src/lib/i18n/core.mjs";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SRC = join(WEB, "src");

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function renderText(text, parts) {
  return applyRichParts(text, parts).join("");
}

test("all 7 fixed rich() keys render cleanly with no leftover '{' or '<'", () => {
  const t = makeT("en");
  const cases = [
    [
      renderText(t("meet ≥4.0{br}{count} scored roles"), { br: "\n", count: "12" }),
      "meet ≥4.0\n12 scored roles",
    ],
    [
      renderText(t("This will permanently remove <b>“</b>{title}<b>”</b> from disk. This cannot be undone."), {
        b: (c) => c,
        title: "Staff Role",
      }),
      "This will permanently remove “Staff Role” from disk. This cannot be undone.",
    ],
    [
      renderText(t("Reads the public web with {cli} — it costs your tokens."), { cli: "Claude Code" }),
      "Reads the public web with Claude Code — it costs your tokens.",
    ],
    [
      renderText(t("matched {keyword}"), { keyword: "rust" }),
      "matched rust",
    ],
    [
      renderText(
        t("No {target} yet. Copy <code2>templates/portals.example.yml</code2> to {target} and list the companies to watch. A health check does not create that file."),
        { target: "portals.yml", code2: (c) => c },
      ),
      "No portals.yml yet. Copy templates/portals.example.yml to portals.yml and list the companies to watch. A health check does not create that file.",
    ],
    [
      renderText(t("{live} live · {broken} broken · {total} tracked"), { live: "8", broken: "1", total: "9" }),
      "8 live · 1 broken · 9 tracked",
    ],
    [
      renderText(t("{scanned} scanned · {paused} paused · run a health check to see which boards still answer"), {
        scanned: "5",
        paused: "2",
      }),
      "5 scanned · 2 paused · run a health check to see which boards still answer",
    ],
  ];

  for (const [actual, expected] of cases) {
    assert.equal(actual, expected);
    assert.equal(actual.includes("{"), false, `leftover '{' in: ${actual}`);
    assert.equal(actual.includes("<"), false, `leftover '<' in: ${actual}`);
  }
});

test("no rich() key in web/src uses self-closing tags or {slot} inside a paired tag", () => {
  const richT = /\brich\(\s*t\(\s*"((?:[^"\\]|\\.)*)"/g;
  const richTN = /\brich\(\s*t\.n\(\s*[^,]+,\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"/g;
  const selfClosing = /<\w+\s*\/>/;
  const pairedTag = /<(\w+)>([\s\S]*?)<\/\1>/g;

  const errors = [];
  for (const file of walk(SRC)) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(richT)) {
      const key = m[1];
      if (selfClosing.test(key)) errors.push(`${file}: self-closing tag in "${key}"`);
      for (const tag of key.matchAll(pairedTag)) {
        if (/\{\w+\}/.test(tag[2])) errors.push(`${file}: {slot} inside <${tag[1]}> in "${key}"`);
      }
    }
    for (const m of src.matchAll(richTN)) {
      for (const key of [m[1], m[2]]) {
        if (selfClosing.test(key)) errors.push(`${file}: self-closing tag in "${key}"`);
        for (const tag of key.matchAll(pairedTag)) {
          // t.n() interpolates {n} before rich() sees the string; any other {slot} is invalid.
          const inner = tag[2].replaceAll("{n}", "");
          if (/\{\w+\}/.test(inner)) errors.push(`${file}: {slot} inside <${tag[1]}> in "${key}"`);
        }
      }
    }
  }

  assert.deepEqual(errors, []);
});
