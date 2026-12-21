// parseCompText reads the pay period a posting states in its own language:
// "R$ 8.000 - R$ 10.000 por mês" is a monthly band, not R$8,000 a year.
// advertised_comp is copied verbatim from the JD, so the words arrive in
// Portuguese, Spanish, German or French.
// Run: node --test tests/comp-fields-local-periods.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText, compFromAts, compFromReport } from '../lib/comp-fields.mjs';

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
  assert.deepEqual(range('bis zu 3.200 € (35h/Woche)'), [3200, 3200, 'EUR', 'year']);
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
