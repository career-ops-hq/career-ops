// Parser and validator edge cases for lib/comp-fields.mjs.
// Run: node --test tests/comp-fields-parse.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeCompFields } from '../lib/comp-fields.mjs';

test('non-scalar comp values are rejected, not coerced', () => {
  const base = { comp_source: 'jd_stated', comp_period: 'year', comp_type: 'base', comp_currency: 'USD' };
  assert.doesNotThrow(() => normalizeCompFields({ ...base, comp_min: { toString: 1 }, comp_max: 150000 }));
  assert.equal(normalizeCompFields({ ...base, comp_min: { toString: 1 }, comp_max: 150000 }).comp_min, null);
  const seq = normalizeCompFields({ ...base, comp_min: [100000, 150000], comp_max: [1] });
  assert.equal(seq.comp_min, null);
  assert.equal(seq.comp_max, null);
  assert.equal(normalizeCompFields({ ...base, comp_min: '$150,000', comp_max: 200000 }).comp_min, 150000);
  assert.equal(normalizeCompFields({ ...base, comp_min: 1, comp_currency: ['USD'] }).comp_currency, null);
  assert.equal(normalizeCompFields({ ...base, comp_min: 1, comp_period: ['year'] }).comp_period, null);
});

import { parseCompText } from '../lib/comp-fields.mjs';

test('the basis named with the range wins over a component word', () => {
  assert.equal(parseCompText('Total compensation range $150K-$190K, including base and equity').type, 'total');
  assert.equal(parseCompText('$150K-$190K base salary plus bonus').type, 'base');
  assert.equal(parseCompText('Base salary $150K-$190K').type, 'base');
});

import { baseShare, normalizeSalary } from '../lib/comp-fields.mjs';

test('baseShare reads the whole percentage, decimals included', () => {
  assert.equal(baseShare('62.50% base, 37.50% variable'), 0.625);
  assert.equal(baseShare('base 62.5%'), 0.625);
  assert.equal(baseShare('60% base / 40% commission'), 0.6);
  const f = { comp_min: 200000, comp_max: 200000, comp_currency: 'USD', comp_period: 'year', comp_type: 'ote', comp_source: 'jd_stated' };
  assert.equal(normalizeSalary(f, { text: '62.50% base' }).min, 125000);
});

test('the period next to the amounts wins over a payment schedule', () => {
  const salary = parseCompText('£60,000-£70,000 per year, paid monthly');
  assert.deepEqual([salary.min, salary.max, salary.period], [60000, 70000, 'year']);
  const monthly = parseCompText('£5,000-£6,000 per month');
  assert.deepEqual([monthly.min, monthly.max], [60000, 72000]);
  const hourly = parseCompText('$30-$35 per hour, paid monthly');
  assert.deepEqual([hourly.min, hourly.max, hourly.period], [30, 35, 'hour']);
});

test('bands stated in different pay units are not combined', () => {
  assert.equal(parseCompText('$120,000-$140,000 per year; $30-$35 per hour for training'), null);
  assert.equal(parseCompText('$5,000-$6,000 per month; $60,000-$72,000 per year'), null);
  const shared = parseCompText('$120,000-$140,000 per year (NY); $110,000-$130,000 (CA)');
  assert.deepEqual([shared.min, shared.max, shared.bands], [110000, 140000, 2]);
});

test('bands in different currencies are not combined', () => {
  assert.equal(parseCompText('USD 100,000-120,000 (US); CAD 140,000-160,000 (Canada)'), null);
  const same = parseCompText('USD 100,000-120,000 (NY); USD 90,000-110,000 (TX)');
  assert.deepEqual([same.min, same.max, same.currency], [90000, 120000, 'USD']);
  const inherited = parseCompText('$100,000-$120,000 (NY); 90,000-110,000 (TX)');
  assert.equal(inherited.currency, 'USD');
});

import { compFromReport, writeCompFields, compFromAts } from '../lib/comp-fields.mjs';
import { loadMachineSummary } from '../lib/machine-summary.mjs';

function report({ comp = '', adv = 'null', blockD = '' } = {}) {
  return `# Eval\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: "X"\nrole: "Y"\nscore: 4.0\nadvertised_comp: ${adv}\n${comp}\`\`\`\n\n## D) Comp\n\n${blockD}\n\n## E) Next\n`;
}
const NONE = 'comp_source: "none"\ncomp_min: null\ncomp_max: null\n';

test('a recorded none does not hide a posted range in Block D', () => {
  const posted = 'The JD lists a posted range of $130K-$160K for this role.';
  for (const comp of ['', NONE]) {
    const r = compFromReport(report({ comp, blockD: posted }));
    assert.equal(r.status, 'parsed', `comp=${JSON.stringify(comp)}`);
    assert.deepEqual([r.fields.comp_min, r.fields.comp_max, r.fields.comp_source], [130000, 160000, 'jd_stated']);
  }
  const market = compFromReport(report({ comp: NONE, blockD: 'Glassdoor estimates $95K-$110K for the title.' }));
  assert.equal(market.fields.comp_source, 'none');
  assert.equal(market.fields.comp_min, null);
  const est = compFromReport(report({ comp: 'comp_source: "estimate"\ncomp_min: 1\ncomp_max: 2\n', blockD: 'Levels.fyi median $140K-$190K for peers.' }));
  assert.equal(est.clearedEstimate, true);
});

test('a benchmark in a clause is not posted pay because the line mentions the posting', () => {
  const silent = compFromReport(report({ blockD: 'The posting is silent on compensation, but the typical range is $100K-$130K.' }));
  assert.notEqual(silent.fields?.comp_source, 'jd_stated');
  assert.equal(silent.fields?.comp_min ?? null, null);
  const posted = compFromReport(report({ blockD: 'The posting lists a range of $130K-$160K, which is above the market median.' }));
  assert.equal(posted.status, 'parsed');
  assert.equal(posted.fields.comp_min, 130000);
});

test('comp fields are written after a multiline advertised_comp value', () => {
  const fields = { comp_min: 150000, comp_max: 200000, comp_currency: 'USD', comp_period: 'year', comp_type: 'base', comp_source: 'jd_stated' };
  for (const adv of ['>-\n  $150K-$200K\n  per year', '"$150K-$200K"', '|\n  $150K-$200K\n\n  per year']) {
    const md = report({ adv });
    const out = writeCompFields(md, fields);
    const ms = loadMachineSummary(out);
    assert.ok(ms, JSON.stringify(adv));
    assert.equal(ms.comp_min, 150000, JSON.stringify(adv));
    assert.equal(ms.comp_source, 'jd_stated');
    assert.match(String(ms.advertised_comp), /\$150K-\$200K/);
  }
});

test('an ATS salary cell with no currency keeps its bounds and leaves the currency null', () => {
  const bare = compFromAts('115000-130000');
  assert.deepEqual([bare.comp_min, bare.comp_max, bare.comp_currency, bare.comp_source], [115000, 130000, null, 'jd_stated']);
  const coded = compFromAts('180000-220000 USD');
  assert.deepEqual([coded.comp_min, coded.comp_max, coded.comp_currency], [180000, 220000, 'USD']);
  assert.equal(compFromAts('115000').comp_min, 115000);
  assert.equal(compFromAts('no figure'), null);
  assert.equal(compFromAts('Salary not disclosed (updated 2026)'), null);
  assert.equal(parseCompText('115000-130000'), null);
});
