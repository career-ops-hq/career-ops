// tests/vc-portfolios-accented-slugs.test.mjs — a seed company's slug is probed
// as an ATS board name, so an accented letter must fold to its ASCII base letter
// instead of becoming a dash ("Zürich" → "zurich", not "z-rich") (#9993).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseA16zPayload, parseYCPayload } from '../seeds/vc-portfolios.mjs';

test('YC: a slug derived from an accented name folds the accents', () => {
  const [company] = parseYCPayload({ companies: [{ name: 'Société Générale' }] });
  assert.equal(company.slug, 'societe-generale');
  assert.equal(company.name, 'Société Générale');
});

test('YC: an explicit slug is kept as the API gives it', () => {
  const [company] = parseYCPayload({ companies: [{ name: 'Zürich Insurance', slug: 'zurich-na' }] });
  assert.equal(company.slug, 'zurich-na');
});

test('a16z: an accented name folds, and its legal suffix is still dropped', () => {
  const html = '<script>window.a16z_portfolio_companies = [{"title":"Nestlé Søren, Inc."}];</script>';
  const [company] = parseA16zPayload(html);
  assert.equal(company.slug, 'nestle-soren');
  assert.equal(company.name, 'Nestlé Søren, Inc.');
});

test('YC and a16z: a trademark sign is dropped from the slug, not spelled out', () => {
  const [fromYC] = parseYCPayload({ companies: [{ name: 'Acme™' }] });
  const [fromA16z] = parseA16zPayload('<script>window.a16z_portfolio_companies = [{"title":"Acme™"}];</script>');
  assert.equal(fromYC.slug, 'acme');
  assert.equal(fromA16z.slug, 'acme');
});
