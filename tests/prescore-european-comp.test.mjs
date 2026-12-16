// Compensation read from a posting written in German, Spanish, French,
// Portuguese, Italian, Dutch, Swedish or Polish, and "between X and Y" bands.
//
// Before: "Gehalt zwischen 60.000 und 75.000 EUR" read as a single 75.000 figure
// (the lower bound was lost), "between $90,000 and $120,000" as two separate
// figures, "35.000€ a 45.000€" and "45 000 € à 55 000 €" as two figures, and a
// monthly figure written "por mês", "per maand", "i månaden", "miesięcznie" or
// "al mese" as an annual salary, so a monthly pay of 9 000 to 12 000 zł was
// scored as an annual band below a 48 000 PLN floor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJdComp, scoreComp, profileFloor } from '../prescore.mjs';

const bands = (text) => extractJdComp(text).annual.map((f) => [f.min, f.max, f.currency]);

test('"and" joins the bounds of a band after "between"', () => {
  for (const [text, expected] of [
    ['Salary between $90,000 and $120,000 a year', [[90000, 120000, 'USD']]],
    ['between 90,000 and 120,000 USD', [[90000, 120000, 'USD']]],
    ['Gehalt zwischen 60.000 und 75.000 EUR', [[60000, 75000, 'EUR']]],
    ['Salario entre 40.000 y 50.000 € anuales', [[40000, 50000, 'EUR']]],
    ['Salaris tussen €55.000 en €65.000 per jaar', [[55000, 65000, 'EUR']]],
    ['Lön mellan 550 000 och 650 000 SEK per år', [[550000, 650000, 'SEK']]],
  ]) assert.deepEqual(bands(text), expected, text);
});

test('"and" outside a "between" band is still two figures', () => {
  assert.deepEqual(bands('$90,000 and $120,000 bonus').map(([lo, hi]) => [lo, hi]), [[90000, 90000], [120000, 120000]]);
});

test('the figure keeps the words as written', () => {
  assert.equal(extractJdComp('Gehalt zwischen 60.000 und 75.000 EUR').annual[0].raw, '60.000 und 75.000 EUR');
});

test('a band whose bounds both carry the currency, or "a", "tot", "do", is one band', () => {
  for (const [text, expected] of [
    ['Salaire : 45 000 € à 55 000 € brut annuel', [[45000, 55000, 'EUR']]],
    ['Rémunération : 50 k€ - 60 k€', [[50000, 60000, 'EUR']]],
    ['Retribución 35.000€ a 45.000€ bruto/año', [[35000, 45000, 'EUR']]],
    ['Salário anual de 90.000 EUR a 110.000 EUR', [[90000, 110000, 'EUR']]],
  ]) assert.deepEqual(bands(text), expected, text);
});

test('a band closed by a second symbol is one band, not a lone upper bound beside it', () => {
  // "Salary €60.000 – €80.000 €": the closing "€" also reads as a single
  // 80.000 figure, which sat beside the band as a duplicate [80000, 80000].
  assert.deepEqual(bands('Salary €60.000 – €80.000 €'), [[60000, 80000, 'EUR']]);
  // The overlap is only a duplicate when it ends on the same amount: here the
  // trailing match ends at 95.000, so it is a band of its own and stays.
  assert.deepEqual(bands('Salary €60.000 – €80.000 – 95.000 €'), [[60000, 80000, 'EUR'], [80000, 95000, 'EUR']]);
});

test('"euro" and "zł" after the figure name the currency', () => {
  assert.deepEqual(bands('RAL 35.000 - 45.000 euro'), [[35000, 45000, 'EUR']]);
  assert.deepEqual(bands('Stipendio annuo lordo 32.000 - 38.000 euro'), [[32000, 38000, 'EUR']]);
  assert.deepEqual(bands('Wynagrodzenie 120 000 - 150 000 zł rocznie'), [[120000, 150000, 'PLN']]);
});

test('a monthly, weekly, daily or hourly pay in these languages is not an annual band', () => {
  for (const text of [
    'Salário: R$ 8.000 a R$ 12.000 por mês',
    'Salário de R$ 8.000 por mês',
    'Stipendio 2.800 € al mese',
    'Salaris tussen €3.500 en €4.500 per maand',
    'Salaris €3.500 maandelijks',
    'Lön 45 000 - 52 000 SEK i månaden',
    'Wynagrodzenie 9 000 - 12 000 zł miesięcznie',
    'Gehalt 4.500 € im Monat',
    'Salaire 3 200 € par mois',
    'Stundenlohn 28 € pro Std.',
    'Paga 18 € all\'ora',
    'Salaris €32 per uur',
    'Wynagrodzenie 60 zł na godzinę',
  ]) {
    const comp = extractJdComp(text);
    assert.deepEqual(comp.annual, [], text);
    assert.ok(comp.nonAnnual, text);
  }
});

test('an annual cadence word keeps a figure annual', () => {
  for (const text of [
    'Gehalt: 55.000 - 65.000 € brutto pro Jahr',
    'Gehalt 65.000 € im Jahr',
    'Salário 90.000 EUR ao ano',
    'Stipendio 38.000 euro all\'anno',
    'Salaris €55.000 per jaar',
    'Lön 550 000 SEK per år',
    'Wynagrodzenie 120 000 zł rocznie',
  ]) assert.equal(extractJdComp(text).annual.length, 1, text);
});

test('a monthly extra beside an annual salary stays separate', () => {
  const comp = extractJdComp('Salario 50.000 € anuales más 200 € por mes de transporte');
  assert.deepEqual(comp.annual.map((f) => f.min), [50000]);
  assert.equal(comp.nonAnnual.raw, '200 €');
  const german = extractJdComp('Gehalt 65.000 € pro Jahr, plus 150 € im Monat Essenszuschuss');
  assert.deepEqual(german.annual.map((f) => f.min), [65000]);
});

test('a monthly pay is unknown against an annual floor, not below it', () => {
  const floor = profileFloor({ compensation: { currency: 'PLN', minimum: 'PLN 48,000' } });
  const monthly = scoreComp(extractJdComp('Wynagrodzenie 9 000 - 12 000 zł miesięcznie'), floor);
  assert.equal(monthly.unknown, true);
  assert.doesNotMatch(monthly.evidence, /below/i);
  const annual = scoreComp(extractJdComp('Wynagrodzenie 120 000 - 150 000 zł rocznie'), floor);
  assert.equal(annual.unknown, false);
});

test('English postings read as before', () => {
  assert.deepEqual(bands('Salary: $120,000 - $150,000'), [[120000, 150000, 'USD']]);
  assert.deepEqual(bands('£50k - £60k'), [[50000, 60000, 'GBP']]);
  assert.deepEqual(bands('Salary: 55,000 to 65,000 EUR'), [[55000, 65000, 'EUR']]);
  assert.deepEqual(extractJdComp('$40 per hour').annual, []);
  assert.deepEqual(extractJdComp('$5,000 per month').annual, []);
});
