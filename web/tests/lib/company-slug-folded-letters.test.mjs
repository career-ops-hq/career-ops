// companySlug() must agree with kebab() in lib/output-names.mjs, which names the
// standard files, for letters NFKD leaves whole (ø, ß, ł, đ, æ).
import { test } from "node:test";
import assert from "node:assert/strict";
import { companySlug } from "../../src/lib/company-slug.mjs";
import { kebab } from "../../../lib/output-names.mjs";

test("companySlug folds ø, ß, ł, đ, æ like kebab()", () => {
  for (const name of ["Ørsted", "Straße GmbH", "Łódź Tech", "Æon Labs", "Đà Nẵng Labs", "Zoë Café", "Acme Corp"]) {
    assert.equal(companySlug(name).slug, kebab(name), name);
  }
});
test("companySlug keeps the old accent-dropping slug as a legacy key", () => {
  assert.deepEqual(companySlug("Ørsted").keys, ["orsted", "rsted"]);
});
test("companySlug lowercases compatibility-form uppercase after NFKD", () => {
  assert.equal(companySlug("\u{1D400}\u{1D402}\u{1D40C}\u{1D404} Corp").slug, "acme-corp");
});
test("companySlug folds through the same web mirror the logo route uses", () => {
  // One fold for the key and the filename: the mirror must give what kebab()
  // gives for every case the parity test covers.
  for (const name of ["Ørsted", "Ŋaro", "\u{1D400}\u{1D402}\u{1D40C}\u{1D404} Corp", "ＮＴＴ Ｄａｔａ"]) {
    assert.equal(companySlug(name)?.slug ?? "", kebab(name), name);
  }
});
test("companySlug still returns null with no Latin letters", () => {
  assert.equal(companySlug("日本電産"), null);
});
