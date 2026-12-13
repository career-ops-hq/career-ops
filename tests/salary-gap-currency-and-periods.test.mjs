import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { compensationCurrency, compensationPeriod, parseAmount } from '../providers/_salary-text.mjs';
import { fold, parseObservations, reportToObservation } from '../salary-gap.mjs';

test('non-English monthly labels classify as monthly and return null from parseAmount', () => {
  for (const label of [
    '3000 EUR Salario mensual',
    '5.000 € Monatsgehalt',
    '4 500 € Salaire mensuel',
    '15 000 zł miesięcznie',
  ]) {
    assert.equal(compensationPeriod(label), 'monthly', label);
    assert.equal(parseAmount(label), null, label);
  }
});

test('13th/14th month installment clause stays neutral in compensationPeriod', () => {
  assert.equal(compensationPeriod('65.000 € inkl. 13. Monatsgehalt'), null);
});

test('non-English annual phrases strip cleanly in parseAmount', () => {
  assert.equal(parseAmount('60.000 EUR par an')?.mid, 60000);
  assert.equal(parseAmount('65.000 € brutto pro Jahr')?.mid, 65000);
});

test('compensationCurrency recognizes Chinese yuan words and avoids mixed-currency guessing', () => {
  assert.equal(compensationCurrency('年薪 60-80 万人民币'), 'CNY');
  assert.equal(compensationCurrency('USD 60-80 万人民币'), '');
  assert.equal(compensationCurrency('€60,000 - €70,000 per year'), 'EUR');
});

test('reportToObservation reads symbol currencies and repeated-currency annual ranges', () => {
  const eurReport = reportToObservation(
    '# Report\n## Machine Summary\n```yaml\ncompany: Acme\nrole: Engineer\nadvertised_comp: "€60,000 - €70,000 per year"\n```',
    '1',
    '2026-10-01',
  );
  assert.equal(eurReport.observation.currency, 'EUR');
  assert.equal(eurReport.observation.parsed.mid, 65000);

  const repeatedIsoReport = reportToObservation(
    '# Report\n## Machine Summary\n```yaml\ncompany: Acme\nrole: Engineer\nadvertised_comp: "65.000 EUR - 75.000 EUR"\n```',
    '2',
    '2026-10-01',
  );
  assert.equal(repeatedIsoReport.observation.currency, 'EUR');
  assert.equal(repeatedIsoReport.observation.parsed.mid, 70000);
});

test('parseObservations handles repeated ISO codes and preserves missing currency metadata', () => {
  const obs = parseObservations(
    '001\t2026-10-01\tactual\t65.000 EUR - 75.000 EUR\tEUR\tcontract\n' +
    '002\t2026-10-01\tactual\t€80,000\t\toffer-letter',
  );
  assert.equal(obs[0].parsed.mid, 70000);
  assert.equal(obs[1].currency, 'UNKNOWN');
});

test('fold preserves insertion order on same-date ties and infers inline profile currency', () => {
  const obs = parseObservations(
    '001\t2026-10-01\tactual\t80k\tEUR\toffer-letter\n' +
    '001\t2026-10-01\tactual\t90k\tEUR\toffer-letter',
  );
  const res = fold(obs, { 1: { company: 'Acme', role: 'Engineer' } }, { amount: '€100k', currency: null });
  assert.equal(res.applications[0].actual.value, 90000);
  assert.deepEqual(res.applications[0].trail.map((x) => x.amount), ['80k', '90k']);
  assert.equal(res.applications[0].desired.currency, 'EUR');
});

test('CLI --relocation infers currency from --gross and rejects sub-annual bare numbers', () => {
  const okOut = JSON.parse(execFileSync(
    process.execPath,
    ['salary-gap.mjs', '--relocation', '--gross', '150k CAD', '--posting-location', 'Halifax, NS', '--home-location', 'Midland, ON'],
    { encoding: 'utf8' },
  ));
  assert.equal(okOut.ok, true);
  assert.equal(okOut.inputs.currency, 'CAD');

  const lowOut = JSON.parse(execFileSync(
    process.execPath,
    ['salary-gap.mjs', '--relocation', '--gross', '20 CAD', '--posting-location', 'Halifax, NS', '--home-location', 'Midland, ON'],
    { encoding: 'utf8' },
  ));
  assert.equal(lowOut.ok, false);
  assert.equal(lowOut.reason, 'below-annual-scale');
});
