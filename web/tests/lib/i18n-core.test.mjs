// Tests for the UI localisation core (src/lib/i18n/core.mjs).
//
// Run:  node --test tests/lib/i18n-core.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { interpolate, intlLocale, isLocale, makeT, normalizeLocale, translate } from "../../src/lib/i18n/core.mjs";

test("English is the source: t() returns the key untouched", () => {
  const t = makeT("en");
  assert.equal(t("Today"), "Today");
  assert.equal(t("Never translated anywhere"), "Never translated anywhere");
});

test("unknown locales fall back to English", () => {
  const t = makeT("fr");
  assert.equal(t("Today"), "Today");
  assert.equal(t("A string added upstream later"), "A string added upstream later");
});

test("placeholders interpolate; unknown ones stay visible instead of vanishing", () => {
  assert.equal(interpolate("{a} of {b}", { a: 1, b: 2 }), "1 of 2");
  assert.equal(interpolate("{a} and {missing}", { a: "x" }), "x and {missing}");
  assert.equal(interpolate("no vars"), "no vars");
});

test("t.n picks singular/plural in English and falls back to English for unknown locales", () => {
  const en = makeT("en");
  assert.equal(en.n(1, "{n} match", "{n} matches"), "1 match");
  assert.equal(en.n(3, "{n} match", "{n} matches"), "3 matches");
  const other = makeT("de");
  assert.equal(other.n(1, "{n} widget", "{n} widgets"), "1 widget");
  assert.equal(other.n(2, "{n} widget", "{n} widgets"), "2 widgets");
});

test("t.ctx falls back to key in English and untranslated contexts", () => {
  const en = makeT("en");
  assert.equal(en.ctx("star", "Action"), "Action");
  assert.equal(en.ctx("no-such-context", "Action"), "Action");
});

test("locale normalisation accepts BCP-47 tags and rejects unsupported locales", () => {
  assert.equal(normalizeLocale("en"), "en");
  assert.equal(normalizeLocale("EN_us"), "en");
  assert.equal(normalizeLocale("de"), "en");
  assert.equal(normalizeLocale(undefined, "en"), "en");
  assert.equal(normalizeLocale("<script>", "en"), "en");
  assert.equal(isLocale("en"), true);
  assert.equal(isLocale("fr"), false);
});

test("translate() and intlLocale() agree with makeT", () => {
  assert.equal(translate("en", "Save"), makeT("en")("Save"));
  assert.equal(intlLocale("en"), "en-US");
});
