// A pay range keeps its size and both ends. The K of "Kč" was read as thousand
// ("1,200,000 Kč" became 1.2 billion, with no currency), a range joined by a
// non-breaking hyphen lost its top, and "1200 - 1500k" started at 1,200.
//
// Run: node --test tests/comp-fields-koruna.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compFromAts, compFromReport, FX_TO_USD, parseCompText, parseProfileAmount } from '../lib/comp-fields.mjs';
import { compensationPeriod } from '../providers/_salary-text.mjs';
import { payRecord } from '../lib/pay-record.mjs';

const range = (text) => {
  const r = parseCompText(text);
  return r && [r.min, r.max, r.currency, r.period];
};

test('crowns are read at their own size, with their currency', () => {
  assert.deepEqual(range('1,200,000 Kč per year'), [1200000, 1200000, 'CZK', 'year']);
  assert.deepEqual(range('1 200 000 Kč per year'), [1200000, 1200000, 'CZK', 'year']);
  assert.deepEqual(range('1.200.000 Kč'), [1200000, 1200000, 'CZK', 'year']);
  assert.deepEqual(range('50000Kč'), [50000, 50000, 'CZK', 'year']);
  for (const sign of ['kč', 'KČ']) assert.deepEqual(range(`1,200,000 ${sign} per year`), [1200000, 1200000, 'CZK', 'year']);
  assert.deepEqual(range('1,200,000 CZK per year'), [1200000, 1200000, 'CZK', 'year']);
  assert.deepEqual(range('350 Kč per hour'), [350, 350, 'CZK', 'hour']);
  assert.deepEqual(range('45k Kč per month'), [540000, 540000, 'CZK', 'year']);
});

test('a range in crowns keeps both ends, wherever the sign stands', () => {
  const want = [540000, 720000, 'CZK', 'year'];
  for (const text of [
    '45 000 - 60 000 Kč per month', '45 000 Kč - 60 000 Kč per month', '45.000 – 60.000 Kč / month',
    'Kč 45 000 - 60 000 per month', 'Kč45,000 - Kč60,000 per month', '45 000 - 60 000 CZK per month',
    '45-60k Kč per month', '45 000 až 60 000 Kč měsíčně', '45 000 až do 60 000 Kč měsíčně', 'od 45 000 do 60 000 Kč měsíčně',
    'od 45 000 Kč do 60 000 Kč měsíčně', 'level 3 45 000 - 60 000 Kč/month',
  ]) assert.deepEqual(range(text), want, text);
  assert.deepEqual(range('from 45 000 Kč per month'), [540000, null, 'CZK', 'year']);
  assert.deepEqual(range('up to 80 000 Kč per month'), [null, 960000, 'CZK', 'year']);
  assert.deepEqual(range('od 45 000 Kč měsíčně'), [540000, null, 'CZK', 'year']);
  assert.deepEqual(range('až 80 000 Kč měsíčně'), [null, 960000, 'CZK', 'year']);
  assert.deepEqual(range('Optometrist OD $120,000'), [120000, 120000, 'USD', 'year']);
  assert.deepEqual(range('50 000 Kč + 10 000 Kč signing bonus'), [50000, 50000, 'CZK', 'year']);
});

test('a Czech pay period counts, also where the word ends in an accented letter', () => {
  for (const text of ['45 000 Kč měsíčně', '45 000 Kč za měsíc', 'Hrubá měsíční mzda: 45 000 Kč', '45 000 Kč/měsíc']) {
    assert.deepEqual(range(text), [540000, 540000, 'CZK', 'year'], text);
    assert.equal(compensationPeriod(text), 'monthly', text);
  }
  for (const text of ['1 200 000 Kč ročně', '1 200 000 Kč ročně, výplata měsíčně', 'Roční mzda 1 200 000 Kč']) {
    assert.deepEqual(range(text), [1200000, 1200000, 'CZK', 'year'], text);
    assert.equal(compensationPeriod(text), 'annual', text);
  }
  assert.deepEqual(range('3 000 Kč za den'), [780000, 780000, 'CZK', 'year']);
  assert.deepEqual(range('3 000 Kč/den'), [780000, 780000, 'CZK', 'year']);
  assert.deepEqual(range('3 000 - 4 000 Kč/den'), [780000, 1040000, 'CZK', 'year']);
  assert.deepEqual(range('Kč 3 000 - 4 000 / den'), [780000, 1040000, 'CZK', 'year']);
  assert.deepEqual(range('1 500 Kč/hod'), [1500, 1500, 'CZK', 'hour']);
  assert.deepEqual(range('3 000 Kč/den hrubého'), [780000, 780000, 'CZK', 'year']);
  assert.deepEqual(range('300 Kč/hod.'), [300, 300, 'CZK', 'hour']);
  // How often it is paid out or a bonus says nothing about the figure, also in front of it.
  for (const text of ['Výplata měsíčně, 300 Kč/hod', 'Výplata měsíčně, 300 CZK/hod', 'Paid monthly, 300 Kč/hod', '300 Kč/hod, výplata měsíčně']) {
    assert.deepEqual(range(text), [300, 300, 'CZK', 'hour'], text);
  }
  for (const text of ['Výplata měsíčně, 3 000 Kč/den', 'Bonusy ročně, 3 000 Kč/den']) {
    assert.deepEqual(range(text), [780000, 780000, 'CZK', 'year'], text);
  }
  assert.deepEqual(range('Směny 12/den, 45 000 - 60 000 Kč měsíčně'), [540000, 720000, 'CZK', 'year']);
  assert.deepEqual(range('45 000 Kč měsíčně, směna 8/den'), [540000, 540000, 'CZK', 'year']);
  assert.deepEqual(range('60 000 CZK / Den Haag'), [60000, 60000, 'CZK', 'year']);
  assert.deepEqual(range('250 Kč za hodinu'), [250, 250, 'CZK', 'hour']);
  assert.deepEqual(range('45 000 Kč, 8 hodin denně'), [45000, 45000, 'CZK', 'year']);
  // The first Czech word is the figure's own, and a period in another language goes before it.
  assert.equal(compensationPeriod('45 000 Kč měsíčně, 13. plat ročně'), 'monthly');
  assert.equal(compensationPeriod('45 000 CZK/měsíc, 13. plat ročně'), 'monthly');
  assert.equal(compensationPeriod('300 CZK/hour, výplata měsíčně'), 'hourly');
  assert.equal(compensationPeriod('8 000 zł/mies., podwyżka za rok'), 'monthly');
  assert.equal(compensationPeriod('1 800 €/month + bonus ročne'), 'monthly');
  assert.equal(compensationPeriod('€50,000 p.a. (mesačne)'), 'annual');
  for (const text of ['€60.000 / Den Haag', 'Amsterdam / Den Haag, €60.000', 'Gehalt €60.000 / den Rest als Bonus']) {
    assert.deepEqual(range(text), [60000, 60000, 'EUR', 'year'], text);
  }
  // A probation time and a monthly bonus name no pay period.
  assert.equal(compensationPeriod('tříměsíční zkušební doba'), null);
  assert.equal(compensationPeriod('měsíční bonus'), null);
});

test('the k is a thousand only when no accented letter follows it', () => {
  assert.equal(range('€25 können'), null);
  assert.equal(range('$45 kép'), null);
  assert.deepEqual(range('€45k'), [45000, 45000, 'EUR', 'year']);
  assert.deepEqual(range('45 k€ - 50 k€'), [45000, 50000, 'EUR', 'year']);
  assert.deepEqual(range('£30kpa'), [30000, 30000, 'GBP', 'year']);
  assert.deepEqual(range('¥500k円'), [500000, 500000, 'JPY', 'year']);
});

test('every hyphen look-alike joins a range', () => {
  for (const dash of ['\u2010', '\u2011', '\u2012', '\u2013', '\u2014', '\u2015', '\u2212', '\uFE63', '\uFF0D', '-']) {
    const name = `U+${dash.codePointAt(0).toString(16)}`;
    assert.deepEqual(range(`$120,000${dash}150,000 per year`), [120000, 150000, 'USD', 'year'], name);
    assert.deepEqual(range(`$120k${dash}$150k`), [120000, 150000, 'USD', 'year'], name);
    const ats = compFromAts(`120000${dash}150000`);
    assert.deepEqual([ats?.comp_min, ats?.comp_max], [120000, 150000], name);
  }
  assert.deepEqual(range('$80,000 + $5,000\u201110,000 signing bonus'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('$2,000, paid bi\u2011weekly'), [52000, 52000, 'USD', 'year']);
});

test('a k written once at the end counts for a lower bound from 1,000 too', () => {
  assert.deepEqual(range('1200 - 1500k SEK per year'), [1200000, 1500000, 'SEK', 'year']);
  assert.deepEqual(range('900 - 1500k SEK per year'), [900000, 1500000, 'SEK', 'year']);
  // A lower bound that is above the figure the k stands on is written out already.
  assert.deepEqual(range('$50,000 - 60k'), [50000, 60000, 'USD', 'year']);
  assert.deepEqual(range('$1,000 - 2k per month'), [12000, 24000, 'USD', 'year']);
});

test('crowns reach the report fields, the dollar value and the profile', () => {
  const md = (pay) => `# Acme\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: "Acme"\nadvertised_comp: "${pay}"\n\`\`\`\n`;
  const { fields } = compFromReport(md('45 000 - 60 000 Kč per month'));
  assert.deepEqual([fields.comp_min, fields.comp_max, fields.comp_currency], [540000, 720000, 'CZK']);
  const record = payRecord(fields, { text: '45 000 - 60 000 Kč per month', derivedOn: '2026-01-01' });
  assert.equal(record.pay_usd_max, Math.round(720000 * FX_TO_USD.CZK));
  const scanned = compFromReport('# Acme\n\n## D) Comp\n\nPosted salary range: 45.000 - 60.000 Kč per month\n').fields;
  assert.deepEqual([scanned.comp_min, scanned.comp_max, scanned.comp_currency], [540000, 720000, 'CZK']);
  const uk = compFromReport('# Acme\n\n## D) Comp\n\nPosted salary range: £30kpa - £35kpa\n').fields;
  assert.deepEqual([uk.comp_min, uk.comp_max], [30000, 35000]);
  assert.deepEqual(parseProfileAmount('1 200 000 Kč'), { min: 1200000, max: 1200000 });
  for (const text of ['45 000 - 60 000 Kč', '45 000 Kč - 60 000 Kč', '45k - 60k Kč']) {
    assert.deepEqual(parseProfileAmount(text), { min: 45000, max: 60000 }, text);
  }
});
