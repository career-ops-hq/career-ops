import { test } from "node:test";
import assert from "node:assert/strict";
import { NB_MESSAGES } from "../../src/lib/i18n/nb.mjs";

const VAR_RE = /\{\w+\}/g;
const TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9]*>/g;

test("every NB_MESSAGES entry is non-empty and preserves placeholders and rich tags", () => {
  const entries = Object.entries(NB_MESSAGES);
  assert.ok(entries.length > 0, "NB_MESSAGES should not be empty");

  for (const [key, value] of entries) {
    assert.equal(typeof value, "string", `translation for "${key}" must be a string`);
    assert.ok(value.trim().length > 0, `translation for "${key}" must not be blank`);

    const source = key.includes("|") && !key.includes(" | ") && /^[a-z0-9_-]+\|/i.test(key)
      ? key.slice(key.indexOf("|") + 1)
      : key;

    const expectedVars = [...source.matchAll(VAR_RE)].map((m) => m[0]).sort();
    const actualVars = [...value.matchAll(VAR_RE)].map((m) => m[0]).sort();
    assert.deepEqual(actualVars, expectedVars, `placeholder mismatch for "${key}": got "${value}"`);

    const expectedTags = [...source.matchAll(TAG_RE)].map((m) => m[0]).sort();
    const actualTags = [...value.matchAll(TAG_RE)].map((m) => m[0]).sort();
    assert.deepEqual(actualTags, expectedTags, `rich tag mismatch for "${key}": got "${value}"`);
  }
});
