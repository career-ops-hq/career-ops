// Pay is only what the posting states. An estimated, market or model figure
// is not pay data: it must never be produced, stored, counted or shown.
// Run: node --test tests/no-estimated-pay.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  compFromReport, isPosted, normalizeCompFields, normalizeSalary, SOURCE_LABELS,
} from '../lib/comp-fields.mjs';
import { payRecord, PAY_SOURCES } from '../lib/pay-record.mjs';

const ESTIMATE = {
  comp_min: 150000, comp_max: 200000, comp_currency: 'USD', comp_period: 'year',
  comp_type: 'base', comp_source: 'estimate',
};

function report({ comp = '', adv = 'null', blockD = '' } = {}) {
  return `# Eval\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: "X"\nrole: "Y"\nscore: 4.0\nadvertised_comp: ${adv}\n${comp}\`\`\`\n\n## D) Comp\n\n${blockD}\n\n## E) Next\n`;
}

const MARKET_TEXTS = [
  'The JD states no salary figure.\n\nGlassdoor estimates a total pay range of $95K-$110K for the title.',
  'No figure posted. Levels.fyi median $140K-$190K for peers.',
  'Market data suggests $120,000 - $150,000 typical for this level.',
  'Estimated range (no posting figure): $100K-$130K.',
];

test('no code path derives an estimate from report text', () => {
  for (const blockD of MARKET_TEXTS) {
    const r = compFromReport(report({ blockD }));
    assert.notEqual(r.fields?.comp_source, 'estimate', blockD);
    assert.notEqual(r.status, 'parsed', blockD);
    if (r.fields) {
      assert.equal(isPosted(r.fields.comp_source), false, blockD);
      assert.equal(r.fields.comp_min, null, blockD);
      assert.equal(r.fields.comp_max, null, blockD);
    }
  }
});

test('a stored estimate reads as not posted everywhere', () => {
  const n = normalizeCompFields(ESTIMATE);
  assert.equal(n.comp_source, 'none');
  assert.equal(n.comp_min, null);
  assert.equal(n.comp_max, null);
  assert.equal(normalizeSalary(ESTIMATE), null);
  assert.equal(payRecord(ESTIMATE, { text: '' }), null);
});

test('a stored estimate with nothing posted is cleared on reprocess', () => {
  const comp = Object.entries(ESTIMATE).map(([k, v]) => `${k}: ${JSON.stringify(v)}\n`).join('');
  const r = compFromReport(report({ comp }));
  assert.equal(r.clearedEstimate, true);
  assert.equal(r.relabel, true);
  assert.equal(r.fields.comp_source, 'none');
  assert.equal(r.fields.comp_min, null);
});

test('posted pay is kept: hourly x 2080 and OTE base split still apply', () => {
  const posted = { ...ESTIMATE, comp_source: 'jd_stated' };
  assert.equal(normalizeSalary(posted).min, 150000);
  assert.equal(normalizeSalary({ ...posted, comp_min: 50, comp_max: 60, comp_period: 'hour' }).min, 50 * 2080);
  assert.equal(normalizeSalary({ ...posted, comp_type: 'ote' }, { text: '60% base / 40% commission' }).min, 90000);
});

test('no label or source value presents an estimate as pay', () => {
  for (const label of Object.values(SOURCE_LABELS)) assert.doesNotMatch(label, /estimat/i);
  for (const v of PAY_SOURCES) assert.doesNotMatch(v, /estimat/i);
});
