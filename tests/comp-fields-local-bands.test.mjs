// parseCompText next to pay periods in other languages: bands on separate lines
// with different units are refused, a cadence label ("Mensuel:") names the period
// of its figure, and a review phrase names none.
// Run: node --test tests/comp-fields-local-bands.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText } from '../lib/comp-fields.mjs';
import { compensationPeriod } from '../providers/_salary-text.mjs';
import { extractJdComp } from '../prescore.mjs';

const range = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.currency, p.period];
};

test('a monthly and a yearly band on separate lines are not one range', () => {
  // The second line was multiplied by 12 with the first: a maximum of 540,000.
  for (const text of [
    '£2,000 - £2,500 pcm\n£40,000 - £45,000 por año',
    '€3.000 - €3.500 al mes\n€40.000 - €45.000 al año',
    '€3.000 - €3.500 per month\n€40.000 - €45.000 brutto pro Jahr',
    '€40.000 - €45.000 jährlich\n€3.000 - €3.500 monatlich',
    // The yearly band has no currency sign of its own.
    '40.000 - 45.000 al año\n€3.000 - €3.500 al mes',
  ]) assert.equal(parseCompText(text), null, text);
  // The same unit in two languages, or on one line only, is still one range.
  assert.deepEqual(range('€40.000 - €45.000 al año\n€50.000 - €55.000 per year'), [40000, 55000, 'EUR', 'year']);
  assert.deepEqual(range('€40.000 - €45.000 al año\n€50.000 - €55.000'), [40000, 55000, 'EUR', 'year']);
  // Days off are no band.
  assert.deepEqual(range('Vacaciones: 25 - 30 al año\n€3.000 - €3.500 al mes'), [36000, 42000, 'EUR', 'year']);
  assert.deepEqual(range('€3,000 - €3,500 monthly\nAcciones: 4000 - 5000 al año'), [36000, 42000, 'EUR', 'year']);
  // A label that is only a period is the pay's, so the two bands do not agree.
  assert.equal(range('EUR 3000 - 3500 al mes\nAnual: 40000 - 45000'), null);
  assert.deepEqual(range('EUR 3000 - 3500 al mes\nMensual: 3200 - 3700'), [36000, 44400, 'EUR', 'year']);
  assert.equal(parseCompText('€3,000 - €3,500 monthly\nSalario: 40000 - 45000 al año'), null);
});

test('an annual word that is not the pay period of its band is no unit', () => {
  for (const extra of ['with annual leave', 'plus annual bonus', 'annual reviews', '(annuale revisione)', '30 días de vacaciones al año', '(soit €54,000 par an)']) {
    assert.deepEqual(range(`€3.000 - €3.500 monthly\n€4.000 - €4.500, ${extra}`), [36000, 54000, 'EUR', 'year'], extra);
    assert.deepEqual(range(`€3.000 - €3.500 monthly\n€4.000 - €4.500 ${extra}`), [36000, 54000, 'EUR', 'year'], extra);
  }
});

test('a cadence label names the period of its figure', () => {
  assert.deepEqual(range('Mensuel: €3.000 - €3.500 (soit €42.000 par an)'), [36000, 42000, 'EUR', 'year']);
  assert.deepEqual(range('Monatlich brutto: €3.000 - €3.500, 60 Tage pro Jahr remote'), [36000, 42000, 'EUR', 'year']);
  // The label can name another item next to the pay.
  assert.deepEqual(range('Salario anual + beneficios: €45.000 - €50.000, paid monthly'), [45000, 50000, 'EUR', 'year']);
  // The bonus's own label, although it holds a word for pay.
  for (const label of ['Gehaltsbonus monatlich + Jahresgehalt', 'Bono salarial mensual + salario anual']) {
    assert.deepEqual(range(`${label}: €45.000 - €50.000`), [45000, 50000, 'EUR', 'year'], label);
  }
  assert.deepEqual(range('Salario mensual + bonus anual: €3.000 - €3.500, paid weekly'), [36000, 42000, 'EUR', 'year']);
  assert.deepEqual(range('Bonus anual + salario: €3.000 - €3.500, paid monthly'), [36000, 42000, 'EUR', 'year']);
  // A label that counts something else does not.
  assert.deepEqual(range('Bonus jährlich: €3.000 - €3.500 per month'), [36000, 42000, 'EUR', 'year']);
  assert.deepEqual(range('30 días al año: €3.000 - €3.500 per month'), [36000, 42000, 'EUR', 'year']);
  // Nor does one that says when something is paid out.
  assert.deepEqual(range('Monatlich ausgezahlter Bonus: €3.000 - €3.500 per year'), [3000, 3500, 'EUR', 'year']);
  assert.deepEqual(range('Monatlich ausgezahltes Gehalt: €40.000 - €45.000 per year'), [40000, 45000, 'EUR', 'year']);
});

test('a review phrase after the figure names no period', () => {
  assert.deepEqual(range('€3.000 - €3.500 (annuale revisione), paid monthly'), [36000, 42000, 'EUR', 'year']);
  assert.deepEqual(range('€3.000 - €3.500 annual review, paid monthly'), [36000, 42000, 'EUR', 'year']);
});

test('a period after a plus belongs to the next item', () => {
  // "a day" made it a day rate: 11,700,000 a year.
  for (const text of ['$45,000 + a day in lieu', '$45,000 + a week of training', '$45,000 + a la semana de formación', '$45,000 + dagelijks reiskosten']) {
    const pay = parseCompText(text);
    assert.deepEqual([pay.min, pay.period, pay.statedPeriod], [45000, 'year', null], text);
  }
  // A plus set against the figure does not separate it from its period.
  assert.equal(parseCompText('€3.000+ al mes').min, 36000);
  assert.equal(parseCompText('€3.000+ brutto pro Monat').min, 36000);
  // Nor does a spaced one when nothing but the period follows it.
  assert.equal(parseCompText('€3.000 + al mes, paid weekly').min, 36000);
  assert.equal(parseCompText('€45.000 + al año, paid monthly').min, 45000);
  assert.equal(parseCompText('€3.000 + pro Monat brutto').min, 36000);
  // A review phrase in front leaves the next item where it is in the text.
  assert.deepEqual(range('$45,000 révision annuelle + a la semana de formación'), [45000, 45000, 'USD', 'year']);
});

test('"pcm" follows a figure grouped with a space that has decimals, or with a thin space', () => {
  for (const text of ['£10 000.50 pcm', '£10\u2009000 pcm']) {
    assert.equal(compensationPeriod(text), 'monthly', JSON.stringify(text));
    assert.deepEqual(extractJdComp(`Salary: ${text}`).annual, [], JSON.stringify(text));
  }
  assert.deepEqual(range('£10\u2009000 pcm'), [120000, 120000, 'GBP', 'year']);
  assert.deepEqual(range('£10 000.50 pcm'), [120006, 120006, 'GBP', 'year']);
});

test('a bonus figure grouped with a space is taken out like one with a comma', () => {
  for (const text of [
    '$10,000 signing bonus', '$60,000 base salary + $10,000 signing bonus', '$25/hr + $1,500 sign-on bonus',
    'Salary: $80,000 - $90,000 signing bonus available', '$5,000 - $10,000 signing bonus, $90,000 base',
    'Treuebonus von 5,000 EUR, Gehalt 60,000 EUR',
  ]) for (const space of [' ', '\u2009']) {
    const spaced = text.replace(/(\d),(?=\d{3})/g, `$1${space}`);
    assert.deepEqual(range(spaced), range(text), JSON.stringify(spaced));
  }
  assert.equal(parseCompText('$10\u2009000 signing bonus'), null);
  assert.equal(parseCompText('$10\u2009000.50 signing bonus'), null);
  assert.deepEqual(range('$60,000 base salary + $10\u2009000.50 signing bonus'), [60000, 60000, 'USD', 'year']);
  assert.deepEqual(range('$60,000 base salary + $10\u2009000 signing bonus'), [60000, 60000, 'USD', 'year']);
});
