// parseCompText reads the pay period a posting states in its own language:
// "R$ 8.000 - R$ 10.000 por mês" is a monthly band, not R$8,000 a year.
// advertised_comp is copied verbatim from the JD, so the words arrive in
// Portuguese, Spanish, German or French.
// Run: node --test tests/comp-fields-local-periods.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText, compFromAts, compFromReport } from '../lib/comp-fields.mjs';
import { compensationPeriod } from '../providers/_salary-text.mjs';

const range = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.currency, p.period];
};

test('a monthly band in another language is annualised', () => {
  assert.deepEqual(range('R$ 8.000 - R$ 10.000 por mês'), [96000, 120000, 'BRL', 'year']);
  assert.deepEqual(range('R$ 8.000 - R$ 10.000 /mês'), [96000, 120000, 'BRL', 'year']);
  assert.deepEqual(range('3.000 - 3.500 € al mes'), [36000, 42000, 'EUR', 'year']);
  assert.deepEqual(range('3.000 - 3.500 € brutos mensuales'), [36000, 42000, 'EUR', 'year']);
  assert.deepEqual(range('4.000 - 5.000 € pro Monat'), [48000, 60000, 'EUR', 'year']);
  assert.deepEqual(range('4.000 - 5.000 € brutto monatlich'), [48000, 60000, 'EUR', 'year']);
});

test('weekly and hourly words in another language set the period too', () => {
  assert.deepEqual(range('1.000 - 1.200 € por semana'), [52000, 62400, 'EUR', 'year']);
  const hourly = parseCompText('€25 - €30 pro Stunde');
  assert.deepEqual([hourly.min, hourly.max, hourly.period, hourly.periodInferred], [25, 30, 'hour', false]);
});

test('an annual word in another language keeps the figure as it is', () => {
  assert.deepEqual(range('45.000 - 55.000 € al año'), [45000, 55000, 'EUR', 'year']);
  assert.deepEqual(range('45.000 - 55.000 € brutto jährlich'), [45000, 55000, 'EUR', 'year']);
});

test('an English period word still wins over a later local one', () => {
  assert.deepEqual(range('$120,000 - $150,000 per year, pagos mensalmente'), [120000, 150000, 'USD', 'year']);
});

test('working hours per week are not the pay period', () => {
  // "35h/Woche" is the contract's hours; the figure is not paid weekly.
  // "bis zu" makes the figure a ceiling (tests/comp-fields-local-caps-floors.test.mjs).
  assert.deepEqual(range('bis zu 3.200 € (35h/Woche)'), [null, 3200, 'EUR', 'year']);
  assert.deepEqual(range('3.500 € brutto, 38,5h pro Woche'), [3500, 3500, 'EUR', 'year']);
  assert.deepEqual(range('3.500 € brutto pro Monat, 38,5h pro Woche'), [42000, 42000, 'EUR', 'year']);
});

test('a work schedule is not the pay period', () => {
  // A schedule with "a week" or "a day" names working time; the band stays yearly.
  assert.deepEqual(range('$120,000 - $150,000, 3 days a week'), [120000, 150000, 'USD', 'year']);
  assert.deepEqual(range('$120,000 - $150,000, one day a week in the office'), [120000, 150000, 'USD', 'year']);
  assert.deepEqual(range('$120,000 - $150,000, work from home 2 days a week'), [120000, 150000, 'USD', 'year']);
  assert.deepEqual(range('$120,000 - $150,000, hybrid (in the office twice a week)'), [120000, 150000, 'USD', 'year']);
  assert.deepEqual(range('$120,000, 40 hours a week'), [120000, 120000, 'USD', 'year']);
  assert.deepEqual(range('$120,000, 8 hours a day'), [120000, 120000, 'USD', 'year']);
  // Day counts with a local period word.
  assert.deepEqual(range('60.000 - 70.000 € brutto, 2 Tage pro Woche im Büro'), [60000, 70000, 'EUR', 'year']);
  assert.deepEqual(range('60.000 - 70.000 € brutto, zwei Tage pro Woche im Büro'), [60000, 70000, 'EUR', 'year']);
  assert.deepEqual(range('45.000 - 55.000 €, 3 jours par semaine sur site'), [45000, 55000, 'EUR', 'year']);
  assert.deepEqual(range('45.000 - 55.000 €, 3 días a la semana en oficina'), [45000, 55000, 'EUR', 'year']);
  assert.deepEqual(range('R$ 8.000 - R$ 10.000 por mês, 3 dias por semana presencial'), [96000, 120000, 'BRL', 'year']);
});

test('a schedule is not the pay period on the English path, or with an adverb', () => {
  // "per week", "weekly" and "daily" are English period words, so a schedule
  // that uses them reached the English check first and won.
  assert.deepEqual(range('$120,000 - $150,000, 40 hours per week'), [120000, 150000, 'USD', 'year']);
  assert.deepEqual(range('$120,000 - $150,000 a year, 40 hours per week'), [120000, 150000, 'USD', 'year']);
  assert.deepEqual(range('£24,000 - £26,000 (37.5 hours per week)'), [24000, 26000, 'GBP', 'year']);
  assert.deepEqual(range('$45,000 - $50,000; 40 hours per week'), [45000, 50000, 'USD', 'year']);
  assert.deepEqual(range('$120,000 - $150,000, 40 hours weekly'), [120000, 150000, 'USD', 'year']);
  assert.deepEqual(range('$120,000 - $150,000, 8 hours daily'), [120000, 150000, 'USD', 'year']);
  // The adverb form in other languages.
  assert.deepEqual(range('€60.000 - €70.000, 40 Stunden wöchentlich'), [60000, 70000, 'EUR', 'year']);
  assert.deepEqual(range('€60.000 - €70.000, 38,5 Std. wöchentlich'), [60000, 70000, 'EUR', 'year']);
  assert.deepEqual(range('€60.000 - €70.000, 8 Stunden täglich'), [60000, 70000, 'EUR', 'year']);
  assert.deepEqual(range('€60.000 - €70.000, 32 uur wekelijks'), [60000, 70000, 'EUR', 'year']);
  assert.deepEqual(range('€3.000 - €3.500 brutto monatlich, 40 Stunden wöchentlich'), [36000, 42000, 'EUR', 'year']);
  // The hours range goes with the schedule, so an ISO code does not make it a second band.
  for (const text of ['USD 25 - 30 per hour; 35 - 40 hours per week', 'USD 25 - 30 per hour, 35 to 40 hours per week', 'USD 25 - 30 per hour, 35-40 hours weekly']) {
    assert.deepEqual(range(text), [25, 30, 'USD', 'hour'], text);
  }
  assert.deepEqual(range('EUR 60.000 - 70.000, 38,5 - 40 Std. wöchentlich'), [60000, 70000, 'EUR', 'year']);
  // The top of a pay band right before the schedule stays with the band.
  assert.deepEqual(range('$60,000 - $70,000 - 40 hours/week'), [60000, 70000, 'USD', 'year']);
  assert.deepEqual(range('$60,000 - 70,000 - 40 hours/week'), [60000, 70000, 'USD', 'year']);
  assert.deepEqual(range('$60 - $70 - 40 hours/week'), [60, 70, 'USD', 'hour']);
  assert.deepEqual(range('$500 - $ 700 - 40 hours/week, paid weekly'), [26000, 36400, 'USD', 'year']);
  assert.deepEqual(range('USD 500 - USD 700 - 40 hours/week, paid weekly'), [26000, 36400, 'USD', 'year']);
  // A yearly count of hours is a schedule too, however it is grouped.
  for (const text of ['USD 30 per hour, 1500 - 1800 hours per year', 'USD 30 per hour, 1,500 - 1,800 hours per year', 'USD 30 per hour, 1500 to 1800 hours a year']) {
    assert.deepEqual(range(text), [30, 30, 'USD', 'hour'], text);
  }
  assert.deepEqual(range('$6,000 - $7,000 per month - 1500 - 1800 hours per year'), [72000, 84000, 'USD', 'year']);
  assert.deepEqual(range('€60.000 - €70.000 - 40 Std. wöchentlich'), [60000, 70000, 'EUR', 'year']);
  assert.deepEqual(range('€3,000 - €4,500 per month - 38,5 - 40 Std. wöchentlich'), [36000, 54000, 'EUR', 'year']);
  // A small band with only a schedule is an hourly rate, as with no period at all.
  const hourly = parseCompText('$25 - $30, 40 hours per week');
  assert.deepEqual([hourly.min, hourly.max, hourly.period, hourly.periodInferred], [25, 30, 'hour', true]);
  // The pay period itself still counts.
  assert.deepEqual(range('$1,000 weekly'), [52000, 52000, 'USD', 'year']);
  assert.deepEqual(range('€1.000 wöchentlich'), [52000, 52000, 'EUR', 'year']);
  assert.deepEqual(range('€400 - €500 daily, 5 days weekly'), [104000, 130000, 'EUR', 'year']);
  assert.deepEqual(range('$1,000 - $1,200 a week, 40 hours a week'), [52000, 62400, 'USD', 'year']);
});

test('a pay unit followed by another word is still the pay period', () => {
  // Only a calendar period after the hours or days word makes a schedule.
  assert.deepEqual(range('€1.000 - €1.200 par jour par personne'), [260000, 312000, 'EUR', 'year']);
  const hourly = parseCompText('€25 par heure par personne');
  assert.deepEqual([hourly.min, hourly.max, hourly.period], [25, 25, 'hour']);
  assert.deepEqual(range('800 € pro Tag pro Person'), [208000, 208000, 'EUR', 'year']);
});

test('the upper end of a monetary band stays separate from the hours after it', () => {
  assert.deepEqual(range('$6,000 - 7,000 - 1800 hours per year'), [6000, 7000, 'USD', 'year']);
  assert.deepEqual(range('USD 6000 to 7000 - 1,800 hours per year'), [6000, 7000, 'USD', 'year']);
  assert.deepEqual(range('$500 - 700 - 40 hours/week, paid weekly'), [26000, 36400, 'USD', 'year']);
  assert.deepEqual(range('USD 30 per hour, 1500 - 1800 hours per year'), [30, 30, 'USD', 'hour']);
});

test('an hours range after a larger single salary goes with the schedule', () => {
  assert.deepEqual(range('USD 100000 - 1500 - 1800 hours per year'), [100000, 100000, 'USD', 'year']);
  assert.deepEqual(range('USD 100,000 - 1,500 to 1,800 hours per year'), [100000, 100000, 'USD', 'year']);
  assert.deepEqual(range('EUR 60000 — 35 - 40 Std. wöchentlich'), [60000, 60000, 'EUR', 'year']);
  assert.deepEqual(range('USD 25 - 15 - 20 hours weekly, paid per hour'), [25, 25, 'USD', 'hour']);
});

for (const [text, expected] of [
  ['zł5000 - 7000 - 1800 hours per year', [5000, 7000, 'PLN']],
  ['Ft5000 - 7000 - 1800 hours per year', [5000, 7000, 'HUF']],
  ['euros 5000 - 7000 - 1800 hours per year', [5000, 7000, 'EUR']],
  ['Ft500 - 700 - 40 hours weekly, paid weekly', [26000, 36400, 'HUF']],
  ['zł5000 - 1800 hours per year', [5000, 5000, 'PLN']],
  ['zł25000 - 1500 - 1800 hours per year', [25000, 25000, 'PLN']],
]) {
  test(`separates the ATS pay from the hours in "${text}"`, () => {
    const fields = compFromAts(text);
    assert.deepEqual(fields && [fields.comp_min, fields.comp_max, fields.comp_currency], expected);
  });
}

test('the period written first wins over a later payment schedule', () => {
  // "wöchentlich ausgezahlt" says when the pay arrives, not what the figure is per.
  const hourly = parseCompText('€80 - €100 pro Stunde, wöchentlich ausgezahlt');
  assert.deepEqual([hourly.min, hourly.max, hourly.period], [80, 100, 'hour']);
  const porHora = parseCompText('R$ 50 por hora, pago semanalmente');
  assert.deepEqual([porHora.min, porHora.max, porHora.period], [50, 50, 'hour']);
  assert.deepEqual(range('€4.000 pro Monat, wöchentlich ausgezahlt'), [48000, 48000, 'EUR', 'year']);
  assert.deepEqual(range('R$ 800 por semana'), [41600, 41600, 'BRL', 'year']);
});

test('a review phrase is not the first period, wherever it starts', () => {
  // "annuale" alone names a year, but "annuale revisione" is review timing.
  assert.deepEqual(range('Retribuzione con annuale revisione: €4.000/mese'), [48000, 48000, 'EUR', 'year']);
  assert.deepEqual(range('€4.000/mese, revisione annuale'), [48000, 48000, 'EUR', 'year']);
});

test('"a week" or "a day" right after the figure is still the pay period', () => {
  assert.deepEqual(range('$1,000 a week'), [52000, 52000, 'USD', 'year']);
  assert.deepEqual(range('$1,000 - $1,200 a week'), [52000, 62400, 'USD', 'year']);
  assert.deepEqual(range('1.000 € a week'), [52000, 52000, 'EUR', 'year']);
  assert.deepEqual(range('$400 a day'), [104000, 104000, 'USD', 'year']);
  assert.deepEqual(range('$200+ a day').slice(0, 1), [52000]);
});

test('a "p/h" rate keeps the whole figure', () => {
  assert.deepEqual(range('$27 - $30p/h'), [27, 30, 'USD', 'hour']);
  assert.deepEqual(range('Salary: £9.97p/h'), [9.97, 9.97, 'GBP', 'hour']);
  assert.deepEqual(range('£10 p/h'), [10, 10, 'GBP', 'hour']);
});

test('a UK "pcm" or "per calendar month" figure is monthly pay', () => {
  assert.deepEqual(range('£2,500 pcm'), [30000, 30000, 'GBP', 'year']);
  assert.deepEqual(range('£2,000 - £2,500 PCM'), [24000, 30000, 'GBP', 'year']);
  assert.deepEqual(range('Salary: £2,500 pcm + benefits'), [30000, 30000, 'GBP', 'year']);
  assert.deepEqual(range('£3,000 p.c.m.'), [36000, 36000, 'GBP', 'year']);
  assert.deepEqual(range('£2,500 / pcm'), [30000, 30000, 'GBP', 'year']);
  assert.deepEqual(range('£3,000 per calendar month'), [36000, 36000, 'GBP', 'year']);
  // "PCM" away from a figure is not a period.
  assert.deepEqual(range('PCM Audio Engineer £45,000'), [45000, 45000, 'GBP', 'year']);
  // Nor is "PCM" after a number that is not money, such as a band or grade.
  assert.deepEqual(range('Band 3 PCM Engineer £45,000'), [45000, 45000, 'GBP', 'year']);
  assert.deepEqual(range('Band 3 and PCM Engineer £45,000'), [45000, 45000, 'GBP', 'year']);
  assert.deepEqual(range('Band 3 AND PCM Engineer £45,000'), [45000, 45000, 'GBP', 'year']);
  assert.deepEqual(range('£2,000 - 2,500 PCM'), [24000, 30000, 'GBP', 'year']);
  assert.deepEqual(range('GBP 2,500 pcm'), [30000, 30000, 'GBP', 'year']);
  // A code after a signed figure may be lower case; each bound may repeat the marker.
  assert.deepEqual(range('£2,500 gbp pcm'), [30000, 30000, 'GBP', 'year']);
  assert.deepEqual(range('£2,000 pcm - £2,500 pcm'), [24000, 30000, 'GBP', 'year']);
  assert.deepEqual(range('£2,000 p.c.m. - £2,500 p.c.m.'), [24000, 30000, 'GBP', 'year']);
  // A slash before the marker goes with it, and "per calendar month" may have any spacing.
  assert.deepEqual(range('£2,000 / pcm - £2,500 / pcm'), [24000, 30000, 'GBP', 'year']);
  assert.deepEqual(range('£2,000/pcm - £2,500/pcm'), [24000, 30000, 'GBP', 'year']);
  assert.deepEqual(range('£2,000 per  calendar month - £2,500 per  calendar month'), [24000, 30000, 'GBP', 'year']);
  assert.deepEqual(range('£30,000 per annum, paid monthly'), [30000, 30000, 'GBP', 'year']);
});

test('the provider classifier reads "pcm" across any dash, and a payroll note does not override "p.a."', () => {
  assert.equal(compensationPeriod('Salary: £2,000 - 2,500 pcm'), 'monthly');
  assert.equal(compensationPeriod('Salary: £2,000 \u2013 2,500 pcm'), 'monthly');
  assert.equal(compensationPeriod('Salary: £2,000 \u2014 2,500 pcm'), 'monthly');
  assert.equal(compensationPeriod('£3,000 per calendar month'), 'monthly');
  assert.equal(compensationPeriod('£45,000 p.a. (paid per calendar month)'), 'annual');
  assert.equal(compensationPeriod('Band 3 \u2014 4 PCM Engineer £45,000'), null);
});

test('a code on the top of a range that opens with a sign may be lower case', () => {
  assert.equal(compensationPeriod('£2,000 - 2,500 gbp pcm'), 'monthly');
  assert.equal(compensationPeriod('£2,000 \u2013 2,500 gbp pcm'), 'monthly');
  assert.equal(compensationPeriod('£2,000 \u2014 2,500 gbp pcm'), 'monthly');
  assert.equal(compensationPeriod('£2,000 to 2,500 gbp per calendar month'), 'monthly');
  // An unsigned range still needs an upper-case code, and the code must be a currency.
  assert.equal(compensationPeriod('2,000 - 2,500 gbp pcm'), null);
  assert.equal(compensationPeriod('2,000 - 2,500 GBP pcm'), 'monthly');
  assert.equal(compensationPeriod('£2,000 - 2,500 abc pcm'), null);
});

test('a k figure before an upper-case code is money for "pcm"', () => {
  assert.deepEqual(range('2.5k GBP pcm'), [30000, 30000, 'GBP', 'year']);
  assert.deepEqual(range('2k - 2.5k GBP pcm'), [24000, 30000, 'GBP', 'year']);
  assert.deepEqual(range('2.5 k GBP per calendar month'), [30000, 30000, 'GBP', 'year']);
  assert.equal(compensationPeriod('2.5k GBP pcm'), 'monthly');
  // The code of an unsigned figure still has to be upper case.
  assert.equal(compensationPeriod('2.5k gbp pcm'), null);
});

test('"pcm" written first is the pay period, as "per month" is', () => {
  for (const text of [
    '£2,500 pcm, paid weekly',
    '£2,500 p.c.m., paid weekly',
    '£2,500 per calendar month, paid weekly',
    '£2,500 per month, paid weekly',
  ]) {
    assert.deepEqual(range(text), [30000, 30000, 'GBP', 'year'], text);
    assert.equal(parseCompText(text).statedPeriod, 'month', text);
  }
  // A "PCM" with no figure in front names no period, so the later word counts.
  assert.deepEqual(range('PCM Engineer £900 per week'), [46800, 46800, 'GBP', 'year']);
  assert.deepEqual(range('£45,000 p.a. (paid per calendar month)'), [45000, 45000, 'GBP', 'year']);
});

test('a "PCM" in a title stays in the text, so the number before it is not joined to the range', () => {
  assert.deepEqual(range('Grade 7 PCM - £40,000 - £50,000'), [40000, 50000, 'GBP', 'year']);
  assert.deepEqual(range('Role 2024 PCM - £40,000 - £50,000'), [40000, 50000, 'GBP', 'year']);
  // The marker after the money is still cut, and still sets the period.
  assert.deepEqual(range('Role 2024 PCM - £2,000 - £2,500 pcm'), [24000, 30000, 'GBP', 'year']);
});

test('a "pcm" on the next line counts only when it ends that line', () => {
  assert.deepEqual(range('£2,500\npcm'), [30000, 30000, 'GBP', 'year']);
  assert.deepEqual(range('£2,000 - £2,500\r\npcm'), [24000, 30000, 'GBP', 'year']);
  // A line that goes on after "PCM" is other text, here a job title.
  assert.deepEqual(range('Salary: £45,000\nPCM Engineer role in Leeds'), [45000, 45000, 'GBP', 'year']);
  assert.equal(compensationPeriod('Salary: £45,000\nPCM Engineer role in Leeds'), null);
});

test('the local period search keeps the full-line decision for PCM', () => {
  for (const text of [
    '€45,000\nPCM Engineer jährlich',
    '€45,000\r\nPCM Engineer jährlich',
    '€45,000\n\nEUR pcm jährlich',
  ]) {
    assert.deepEqual(range(text), [45000, 45000, 'EUR', 'year'], text);
  }
  assert.deepEqual(range('€2,500\npcm'), [30000, 30000, 'EUR', 'year']);
  assert.deepEqual(range('£10,000\nGBP pcm'), [120000, 120000, 'GBP', 'year']);
  assert.deepEqual(range('£10,000\n\nGBP pcm'), [10000, 10000, 'GBP', 'year']);
  assert.deepEqual(range('£10,000 per\n\ncalendar month'), [10000, 10000, 'GBP', 'year']);
});

test('a local period written before a "pcm" figure keeps the band', () => {
  assert.deepEqual(range('€45.000 – 60.000 por año, bonus £2,500 pcm'), [45000, 60000, 'EUR', 'year']);
  assert.deepEqual(range('€60.000 - €70.000 jährlich (€5.000 pcm)'), [60000, 70000, 'EUR', 'year']);
  assert.deepEqual(range('£30,000 - £36,000 jährlich, £2,500 pcm'), [30000, 36000, 'GBP', 'year']);
  assert.deepEqual(range('£20 - £25 pro Stunde, £2,500 pcm'), [20, 25, 'GBP', 'hour']);
  // Written first, "pcm" is the band's period, as "per month" is.
  for (const text of ['£2,500 - £3,000 pcm, bonus jährlich', '£2,500 - £3,000 per month, bonus jährlich']) {
    assert.deepEqual(range(text), [30000, 36000, 'GBP', 'year'], text);
    assert.equal(parseCompText(text).statedPeriod, 'month', text);
  }
});

test('a local period that belongs to a figure keeps the band over a later English word', () => {
  assert.deepEqual(range('€45.000 – 60.000 por año, £2,500 per month'), [45000, 60000, 'EUR', 'year']);
  assert.deepEqual(range('€60.000 - €70.000 brutto pro Jahr (€5.000 monthly)'), [60000, 70000, 'EUR', 'year']);
  assert.deepEqual(range('45.000 - 50.000 € brut/an, paid monthly'), [45000, 50000, 'EUR', 'year']);
  assert.deepEqual(range('EUR 45.000 - 50.000 al año, paid biweekly'), [45000, 50000, 'EUR', 'year']);
  assert.deepEqual(range('€2.500 - €3.000 al mes, 14 payments per year'), [30000, 36000, 'EUR', 'year']);
  assert.deepEqual(range('€20 - €25 pro Stunde, €3.500 per month'), [20, 25, 'EUR', 'hour']);
  // The label in front of a figure names its period too.
  assert.deepEqual(range('Salario anual: €45.000 – 60.000, £2,500 per month'), [45000, 60000, 'EUR', 'year']);
  assert.deepEqual(range('Monatsgehalt €3.000 - €3.500, reviewed per year'), [36000, 42000, 'EUR', 'year']);
  // Payroll wording counts only when nothing else names a period.
  assert.deepEqual(range('Paid monthly: €60.000 al año'), [60000, 60000, 'EUR', 'year']);
});

test('a local period that counts something else leaves the English word in charge', () => {
  for (const lead of ['30 días al año, ', '30 Tage Urlaub pro Jahr, ', 'Salario: 14 pagas al año, ', 'Bonus jährlich, ']) {
    for (const period of ['per month', 'pcm']) {
      const text = `${lead}€3.000 ${period}`;
      assert.deepEqual(range(text), [36000, 36000, 'EUR', 'year'], text);
    }
  }
  // The period of a bonus is not the period of the pay beside it.
  assert.deepEqual(range('€3.000 - €3.500 plus bonus jährlich, per month'), [36000, 42000, 'EUR', 'year']);
});

test('an English cadence before a "pcm" figure is judged as before "per month"', () => {
  // Payroll wording, a yearly bonus and yearly leave do not name the figure's period.
  for (const lead of ['Paid biweekly: ', 'Annual bonus and ', '25 days holiday a year, ', 'Bonus p.a. ', 'Reviewed twice a year: ']) {
    for (const period of ['pcm', 'per month']) {
      const text = `${lead}£2,500 ${period}`;
      assert.deepEqual(range(text), [30000, 30000, 'GBP', 'year'], text);
      assert.equal(parseCompText(text).statedPeriod, 'month', text);
    }
  }
  // A yearly band written first still keeps its period.
  assert.deepEqual(range('£30,000 - £36,000 a year, £2,500 pcm'), [30000, 36000, 'GBP', 'year']);
});

test('an open-ended figure keeps its "pcm"', () => {
  assert.deepEqual(range('£2,500+ pcm'), [30000, null, 'GBP', 'year']);
  assert.deepEqual(range('£2,000 - £2,500+ pcm'), [24000, 30000, 'GBP', 'year']);
  assert.deepEqual(range('£45,000 a year, C++ PCM Engineer'), [45000, 45000, 'GBP', 'year']);
});

test('a "pcm" wrapped onto the next line stays with its band when bands are compared', () => {
  // Mixed units are refused whichever line the marker sits on.
  for (const text of [
    '£2,000 - £2,500 pcm\n£40,000 - £50,000 per year',
    '£2,000 - £2,500\npcm\n£40,000 - £50,000 per year',
    '£2,000 - £2,500\r\npcm\r\n£40,000 - £50,000 per year',
  ]) {
    assert.equal(parseCompText(text), null, text);
  }
  assert.deepEqual(range('£2,000 - £2,500\npcm\n£2,600 - £3,000 pcm'), [24000, 36000, 'GBP', 'year']);
});

test('a verbatim advertised_comp in Portuguese reaches the tracker as yearly pay', () => {
  const md = '# Eval\n\n## Machine Summary\n\n```yaml\ncompany: "X"\nrole: "Y"\nscore: 4.0\nadvertised_comp: "R$ 8.000 - R$ 10.000 por mês"\n```\n';
  const r = compFromReport(md);
  assert.equal(r.status, 'parsed');
  assert.deepEqual([r.fields.comp_min, r.fields.comp_max, r.fields.comp_currency, r.fields.comp_period], [96000, 120000, 'BRL', 'year']);
});

// CodeRabbit on #8957: a band that states its own period is scaled to that period, so the
// line's first period word must not report it on another basis.
test('a band that states its own period reports that basis, whatever the label says', () => {
  const monthly = parseCompText('Hourly payroll: $5,000-$6,000 per month');
  assert.deepEqual(
    [monthly.min, monthly.max, monthly.currency, monthly.period, monthly.statedPeriod],
    [60000, 72000, 'USD', 'year', 'month'],
  );
  // Without a stated period the label's word still sets the basis.
  assert.deepEqual(range('Hourly payroll: $5,000-$6,000'), [5000, 6000, 'USD', 'hour']);
  // A single figure carries its own period too: 5000 a month is 60000 a year, not 5000 an
  // hour (CodeRabbit on #8957).
  const one = parseCompText('Hourly payroll: $5,000 per month');
  assert.deepEqual([one.min, one.max, one.period, one.statedPeriod], [60000, 60000, 'year', 'month']);
  // A band that states an hour is judged as an hourly rate under any label, so the annual
  // floor of 1000 does not throw it away (CodeRabbit on #8957).
  assert.deepEqual(range('Monthly payroll: $30-$35 per hour'), [30, 35, 'USD', 'hour']);
  assert.deepEqual(range('Annual salary: $30-$35 per hour'), [30, 35, 'USD', 'hour']);
});

// CodeRabbit on #8957: a figure's own period decides its minimum and its floor, so a
// daily label does not reject an hourly figure and an hourly label does not let a
// yearly figure through.
test('a single figure is judged by the period it states', () => {
  assert.deepEqual(range('Daily payroll: $30 per hour'), [30, 30, 'USD', 'hour']);
  assert.equal(parseCompText('Daily payroll: $30'), null);
  assert.equal(parseCompText('Hourly payroll: $30 per year'), null);
});

// CodeRabbit on #8957: a bracket is no licence for a cadence, and the raw minimum
// follows the basis the band or the figure states.
test('a bracketed cadence is not the band period, and the raw minimum follows the basis', () => {
  assert.deepEqual(range('Annual salary: £60,000-£70,000 (paid monthly)'), [60000, 70000, 'GBP', 'year']);
  assert.deepEqual(range('Annual salary: £60,000-£70,000 (per month)'), [720000, 840000, 'GBP', 'year']);
  assert.deepEqual(range('Daily payroll: $30-$35 per hour'), [30, 35, 'USD', 'hour']);
  assert.equal(parseCompText('$30 per day'), null);
  assert.equal(parseCompText('$30 per week'), null);
  // A rejected range's endpoints are not standalone figures (CodeRabbit on #8957).
  assert.equal(parseCompText('Annual salary: $30-$60 per day'), null);
  assert.equal(parseCompText('Annual salary: $500 - $60,000'), null);
  assert.equal(parseCompText('Annual salary: $60,000 - $500'), null);
});
