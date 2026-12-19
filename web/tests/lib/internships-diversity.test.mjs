import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeCompanyDiversity,
  isActiveInternshipStatus,
  normalizeCompanyName,
} from "../../src/lib/internships-diversity.mjs";

test("computeCompanyDiversity: empty or missing input returns zeroes", () => {
  for (const input of [[], undefined, null]) {
    const result = computeCompanyDiversity(input);
    assert.equal(result.uniqueCompanies, 0);
    assert.equal(result.totalActive, 0);
    assert.equal(result.diversityRatio, 0);
    assert.equal(result.diversityPct, 0);
    assert.deepEqual(result.duplicateCompanies, []);
    assert.equal(result.duplicateCompanyNames.size, 0);
  }
});

test("isActiveInternshipStatus: distinguishes active vs terminal statuses", () => {
  for (const s of ["wishlist", "applied", "interviewing", "offered", "unknown", "not_posted"]) {
    assert.equal(isActiveInternshipStatus(s), true, `${s} should be active`);
  }
  for (const s of ["rejected", "closed", "accepted"]) {
    assert.equal(isActiveInternshipStatus(s), false, `${s} should be terminal`);
  }
});

test("computeCompanyDiversity: ignores terminal statuses when counting active companies", () => {
  const result = computeCompanyDiversity([
    { company: "Acme", status: "applied" },
    { company: "Acme", status: "rejected" },
    { company: "Acme", status: "closed" },
    { company: "Beta", status: "accepted" },
  ]);

  assert.equal(result.uniqueCompanies, 1);
  assert.equal(result.totalActive, 1);
  assert.equal(result.diversityPct, 100);
  assert.deepEqual(result.duplicateCompanies, []);
});

test("computeCompanyDiversity: groups multiple roles at one company and normalizes case/whitespace", () => {
  const result = computeCompanyDiversity([
    { company: "  Acme Corp ", status: "wishlist" },
    { company: "acme corp", status: "applied" },
    { company: "ACME CORP", status: "interviewing" },
    { company: "Beta Inc", status: "offered" },
  ]);

  assert.equal(result.uniqueCompanies, 2);
  assert.equal(result.totalActive, 4);
  assert.equal(result.diversityRatio, 0.5);
  assert.equal(result.diversityPct, 50);
  assert.deepEqual(result.duplicateCompanies, [{ name: "Acme Corp", count: 3 }]);
  assert.equal(result.duplicateCompanyNames.has("acmecorp"), true);
  assert.equal(result.duplicateCompanyNames.has("betainc"), false);
});

test("normalizeCompanyName: folds punctuation and preserves display name", () => {
  assert.equal(normalizeCompanyName("  OpenAI, Inc. "), "openaiinc");
  assert.equal(normalizeCompanyName("Acme Corp."), normalizeCompanyName("Acme Corp"));
  assert.equal(normalizeCompanyName(""), "");
  assert.equal(normalizeCompanyName(undefined), "");

  const result = computeCompanyDiversity([
    { company: "Acme Corp.", status: "applied" },
    { company: "Acme Corp", status: "wishlist" },
  ]);
  assert.equal(result.uniqueCompanies, 1);
  assert.equal(result.totalActive, 2);
  assert.deepEqual(result.duplicateCompanies, [{ name: "Acme Corp.", count: 2 }]);
});
