// normalizeMemoryFact cuts a long fact at MEMORY_FACT_MAX without splitting an
// emoji: half of a surrogate pair would be saved, and shown on the confirm
// card, as U+FFFD.
//
// Run:  node --test tests/lib/memory-fact-cut.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { MEMORY_FACT_MAX, normalizeMemoryFact } from "../../src/lib/memory-fact.mjs";

test("a fact whose cut falls inside an emoji ends before it", () => {
  const fact = `${"a".repeat(MEMORY_FACT_MAX - 1)}😀 more`;
  const out = normalizeMemoryFact(fact);
  assert.equal(out.isWellFormed(), true);
  assert.equal(out, "a".repeat(MEMORY_FACT_MAX - 1));
});

test("an emoji that fits is kept, and short or plain text is unchanged", () => {
  const fits = `${"a".repeat(MEMORY_FACT_MAX - 2)}😀`;
  assert.equal(normalizeMemoryFact(fits), fits);
  assert.equal(normalizeMemoryFact("  two   words \n"), "two words");
  const plain = "b".repeat(MEMORY_FACT_MAX + 50);
  assert.equal(normalizeMemoryFact(plain).length, MEMORY_FACT_MAX);
});
