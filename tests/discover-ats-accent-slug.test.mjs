// tests/discover-ats-accent-slug.test.mjs — accented and symbol-bearing
// company names fold to clean ASCII slugs in discover-ats.mjs and
// seeds/vc-portfolios.mjs (#9993).
//
// Run: node --test tests/discover-ats-accent-slug.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveSlug } from '../discover-ats.mjs';
import { parseYCPayload, parseA16zPayload } from '../seeds/vc-portfolios.mjs';

const CASES = [
  ['Zürich Insurance', 'zurich-insurance'],
  ['Société Générale', 'societe-generale'],
  ['Straße Øresund', 'strasse-oresund'],
  ['Acme™', 'acme'],
  ['Acme℠', 'acme'],
  ['Acme®', 'acme'],
  ['Acme©', 'acme'],
  ['Łódź Đorđe Æther Œuvre', 'lodz-dorde-aether-oeuvre'],
];

test('deriveSlug folds accented and non-decomposing Latin names and strips ™/℠/®/©', () => {
  for (const [input, expected] of CASES) {
    assert.equal(deriveSlug(input), expected, `deriveSlug(${JSON.stringify(input)})`);
  }
});

test('parseYCPayload fallback slug folds accents and strips ™/℠/®/©', () => {
  const companies = CASES.map(([name]) => ({ name, website: 'https://example.com' }));
  // Note: Acme™, Acme℠, Acme®, Acme© all fold to "acme", so YC deduplicates by slug;
  // verify each case individually so deduplication does not hide a mismatch.
  for (const [name, expected] of CASES) {
    const out = parseYCPayload({ companies: [{ name, website: 'https://example.com' }] });
    assert.equal(out.length, 1, `expected 1 entry for ${name}`);
    assert.equal(out[0].slug, expected, `YC fallback slug for ${JSON.stringify(name)}`);
  }
  // Suppress unused variable warning if any
  assert.ok(companies.length > 0);
});

test('parseA16zPayload a16zSlug folds accents and strips ™/℠/®/©', () => {
  for (const [name, expected] of CASES) {
    const html = `<div data-companies="${JSON.stringify([{ name, company_url: 'https://example.com' }]).replace(/"/g, '&quot;')}"></div>`;
    const out = parseA16zPayload(html);
    assert.equal(out.length, 1, `expected 1 entry for ${name}`);
    assert.equal(out[0].slug, expected, `a16z slug for ${JSON.stringify(name)}`);
  }

  const legalHtml = `<div data-companies="${JSON.stringify([
    { name: 'Société Générale, Inc.', company_url: 'https://example.com' },
    { name: 'Zürich Insurance (CH)', company_url: 'https://example.com' },
  ]).replace(/"/g, '&quot;')}"></div>`;
  const legalOut = parseA16zPayload(legalHtml);
  assert.deepEqual(legalOut.map((c) => c.slug), ['societe-generale', 'zurich-insurance']);
});
