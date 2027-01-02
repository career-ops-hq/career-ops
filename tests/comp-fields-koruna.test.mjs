// A pay range keeps its size and both ends. The K of "Kč" was read as thousand
// ("1,200,000 Kč" became 1.2 billion, with no currency), a range joined by a
// non-breaking hyphen lost its top, and "1200 - 1500k" started at 1,200.
//
// Run: node --test tests/comp-fields-koruna.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compFromAts, compFromReport, FX_TO_USD, parseCompText, parseProfileAmount } from '../lib/comp-fields.mjs';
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
  // The Czech words count for crowns only.
  for (const text of ['od €45,000', 'až €45,000', 'až do €45,000', 'od €45,000, stravenky Kč']) {
    assert.deepEqual(range(text), [45000, 45000, 'EUR', 'year'], text);
  }
  assert.deepEqual(range('Optometrist OD $120,000'), [120000, 120000, 'USD', 'year']);
  assert.deepEqual(range('Optometrist OD 45 000 Kč měsíčně'), [540000, 540000, 'CZK', 'year']);
  assert.deepEqual(range('50 000 Kč + 10 000 Kč signing bonus'), [50000, 50000, 'CZK', 'year']);
});

test('Czech pay per month is told from yearly pay by its amount', () => {
  for (const text of [
    '45 000 Kč měsíčně', '45 000 Kč za měsíc', 'Hrubá měsíční mzda: 45 000 Kč', '45 000 Kč/měsíc', '45 000 Kč/měsíčně',
    '45 000 Kč v hrubém měsíčně', 'Nabízíme měsíčně 45 000 Kč', '45 000 CZK měsíčně, 13. plat ročně', 'Bonusy ročně, mzda 45 000 Kč měsíčně',
    '45 000 Kč, výplata měsíčně', '45 000 Kč měsíčně, směna 8/den', '45 000 Kč měsíčně, nástup 2026',
  ]) assert.deepEqual(range(text), [540000, 540000, 'CZK', 'year'], text);
  assert.equal(parseCompText('45 000 Kč měsíčně').statedPeriod, 'month');
  for (const text of [
    '1 200 000 Kč', '1 200 000 Kč ročně', '1 200 000 Kč ročně, výplata měsíčně', 'Roční mzda 1 200 000 Kč',
    '1 200 000 Kč, příspěvek na stravování měsíčně', '1 200 000 Kč, bonus: měsíční plat navíc',
  ]) assert.deepEqual(range(text), [1200000, 1200000, 'CZK', 'year'], text);
  assert.deepEqual(range('240 000 Kč ročně, výplata měsíčně'), [240000, 240000, 'CZK', 'year']);
  assert.deepEqual(range('299 999 Kč měsíčně'), [3599988, 3599988, 'CZK', 'year']);
  assert.deepEqual(range('300 000 Kč měsíčně'), [300000, 300000, 'CZK', 'year']);
  // The top of a range decides.
  assert.deepEqual(range('Směny 12/den, 45 000 - 60 000 Kč měsíčně'), [540000, 720000, 'CZK', 'year']);
  assert.deepEqual(range('280 000 - 400 000 Kč, bonus měsíčně'), [280000, 400000, 'CZK', 'year']);
});

test('the Czech words change nothing for pay in another currency', () => {
  for (const text of ['€60,000 (bonus měsíčně)', '€60,000, mzda měsíčně 10. den', '€60,000. Měsíčně 2 dny volna', '€60,000 / Den Haag', 'Gehalt €60.000 / den Rest als Bonus']) {
    assert.deepEqual(range(text), [60000, 60000, 'EUR', 'year'], text);
  }
});

test('the crowns of a benefit do not change pay in another currency', () => {
  for (const extra of ['stravenky 150 Kč/den', 'stravenky 150 Kč za den', 'přesčas 300 Kč/hod', 'příspěvek 2 000 Kč měsíčně']) {
    const euro = parseCompText(`€50,000 - €60,000, ${extra}`);
    assert.deepEqual([euro.min, euro.max, euro.period], [50000, 60000, 'year'], extra);
    const dollar = parseCompText(`$120,000 - $150,000, ${extra}`);
    assert.deepEqual([dollar.min, dollar.max, dollar.period], [120000, 150000, 'year'], extra);
  }
});

test('the currency is the one the pay figure stands in', () => {
  for (const extra of ['stravenky 150 Kč/den', 'příspěvek 2 000 Kč', 'příspěvek 2 000 Kč měsíčně', 'příspěvek 1 000 - 2 000 CZK']) {
    assert.deepEqual(range(`$120,000 - $150,000, ${extra}`), [120000, 150000, 'USD', 'year'], extra);
    assert.deepEqual(range(`$120,000, ${extra}`), [120000, 120000, 'USD', 'year'], extra);
    assert.deepEqual(range(`50 000 - 60 000 EUR, ${extra}`), [50000, 60000, 'EUR', 'year'], extra);
    assert.deepEqual(range(`50.000 - 60.000 Euro, ${extra}`), [50000, 60000, 'EUR', 'year'], extra);
    assert.deepEqual(range(`1 000 000 Ft - 1 200 000 Ft, ${extra}`), [1000000, 1200000, 'HUF', 'year'], extra);
  }
  for (const extra of ['EUR projekty', 'MultiSport za 1 €']) {
    assert.deepEqual(range(`45 000 - 60 000 Kč měsíčně, ${extra}`), [540000, 720000, 'CZK', 'year'], extra);
  }
  // Crowns right after the other currency's range, or before it, take nothing from it.
  for (const text of [
    '€60,000 - €70,000\nCZK 1,500,000 - 1,750,000', '€60,000 - €70,000 CZK 2,000 allowance',
    '1 200 000 - 1 500 000 CZK (60 000 - 70 000 EUR) per year', 'Prague: CZK 1,200,000 - 1,500,000\nBerlin: €60,000 - €70,000',
  ]) assert.deepEqual(range(text), [60000, 70000, 'EUR', 'year'], text);
  assert.deepEqual(range('1,200,000 CZK (approx. €48,000)'), [48000, 48000, 'EUR', 'year']);
  assert.deepEqual(range('Relocation 50 000 Kč, salary $120,000'), [120000, 120000, 'USD', 'year']);
  assert.deepEqual(range('60 000 €\n2 000 - 3 000 Kč ročně'), [60000, 60000, 'EUR', 'year']);
  // An hourly or daily rate is pay too, however small the figure.
  assert.deepEqual(range('8 000 - 10 000 CZK/day (€320 - €400/day)'), [83200, 104000, 'EUR', 'year']);
  assert.deepEqual(range('1 000 - 1 250 CZK per hour (€40 - €50 per hour)'), [40, 50, 'EUR', 'hour']);
  assert.deepEqual(range('Stravenky 2 000 Kč měsíčně, sazba €50 per hour'), [50, 50, 'EUR', 'hour']);
  assert.deepEqual(range('Relocation 50 000 CZK, rate €400/day'), [104000, 104000, 'EUR', 'year']);
  for (const text of ['Stravenky 2 000 Kč měsíčně, hourly rate €50', 'Stravenky 2 000 Kč měsíčně, €50/Hour']) {
    assert.deepEqual(range(text), [50, 50, 'EUR', 'hour'], text);
  }
  assert.deepEqual(range('Relocation 50 000 CZK, daily rate €400'), [104000, 104000, 'EUR', 'year']);
  assert.deepEqual(range('Meal vouchers 2 000 CZK, £500 pcm'), [6000, 6000, 'GBP', 'year']);
  // Crowns that open the text with their own period or as a range are the pay beside one other
  // amount, unless that is worth far more.
  for (const extra of ['relocation 2,000 EUR', 'relocation €4,000', 'MultiSport 20 EUR, 1500 employees', 'bonus 500 EUR']) {
    assert.deepEqual(range(`90-120k CZK/month, ${extra}`), [1080000, 1440000, 'CZK', 'year'], extra);
    assert.deepEqual(range(`90 000 - 120 000 CZK per month, ${extra}`), [1080000, 1440000, 'CZK', 'year'], extra);
  }
  for (const extra of ['relocation 2 000 EUR', 'relocation €4,000', 'bonus 500 EUR']) {
    assert.deepEqual(range(`90 000 Kč měsíčně, ${extra}`), [1080000, 1080000, 'CZK', 'year'], extra);
  }
  assert.deepEqual(range('80 000 - 110 000 CZK, $1,000 home office'), [80000, 110000, 'CZK', 'year']);
  assert.deepEqual(range('90 000 Kč měsíčně, relocation 2 000 EUR, bonus 1 000 EUR'), [1080000, 1080000, 'CZK', 'year']);
  assert.deepEqual(range('20 000 Kč měsíčně, €60,000 per year'), [60000, 60000, 'EUR', 'year']);
  assert.deepEqual(range('1 000 EUR, mzda 50 000 Kč měsíčně'), [1000, 1000, 'EUR', 'year']);
  assert.deepEqual(range('10 000 CZK/day (€400)'), [2600000, 2600000, 'CZK', 'year']);
  assert.deepEqual(range('1 000 - 2 000 Kč, mzda £50 per hour'), [50, 50, 'GBP', 'hour']);
  assert.deepEqual(range('2 000 - 3 000 Kč ročně, €60,000'), [60000, 60000, 'EUR', 'year']);
  for (const text of ['90,000 CZK per month, EUR payment possible, 1500 employees', '1,200,000 CZK per year, EUR payment possible, 1500 employees']) {
    assert.equal(range(text), null, text);
  }
  assert.deepEqual(range('250 Kč/hod, EUR fakturace, 1500 zaměstnanců'), [250, 250, 'CZK', 'hour']);
  // Pay in the other currency that stays unread does not make the extra the pay.
  for (const text of ['€45 000 do €60 000, stravenky 150 Kč/den', '45k € do 60k €, příspěvek 2 000 CZK ročně',
    'Sazba 50 €/hod, stravné 2 000 Kč měsíčně', 'Sazba 400 EUR/MD, příspěvek 2 000 Kč měsíčně', 'Sazba 400 EUR/den, stravenky 150 Kč/den']) {
    assert.equal(range(text), null, text);
  }
  // Only a mention of another currency, or none, leaves the crowns as the pay.
  for (const text of [
    '90-120k CZK/month, EUR payment possible, 1500 employees', '90,000 - 120,000 CZK per month, paid in EUR, founded 1998',
    'Software engineer, 90-120k CZK/month, 20k customers', 'Backend engineer, 90-120k CZK/month, 20k customers',
  ]) assert.deepEqual(range(text), [1080000, 1440000, 'CZK', 'year'], text);
  assert.deepEqual(range('Salary in EUR: 60,000, příspěvek 2 000 Kč'), [60000, 60000, 'EUR', 'year']);
  // A range is the pay, also after a single amount.
  for (const lead of ['Stravenky 150 Kč/den', 'Obrat 2 000 000 Kč', 'MultiSport za 1 €']) {
    assert.deepEqual(range(`${lead}, mzda 45 000 - 60 000 Kč měsíčně`), [540000, 720000, 'CZK', 'year'], lead);
  }
  assert.deepEqual(range('45 000 do 60 000 EUR'), [60000, 60000, 'EUR', 'year']);
});

test('a period written on the figure wins over a monthly word elsewhere', () => {
  for (const unit of ['/rok', ' per year', ' za rok', ' gross per year', ' Gross per year', ' GROSS per year', ' hrubá mzda za rok', ', per year', ' (per year)', ' brutto ročně', ' (hrubého ročně)']) {
    assert.deepEqual(range(`240 000 Kč${unit}, výplata měsíčně`), [240000, 240000, 'CZK', 'year'], unit);
  }
  for (const unit of ['/h', '/hod', ' na hodinu', ' per hour', ' gross per hour', ' Gross per hour', ' hrubá mzda za hodinu', ', za hodinu', ' čisté za hodinu']) {
    assert.deepEqual(range(`250 Kč${unit}, výplata měsíčně`), [250, 250, 'CZK', 'hour'], unit);
  }
  assert.deepEqual(range('45 000 Kč, ročně 5 týdnů dovolené, výplata měsíčně'), [540000, 540000, 'CZK', 'year']);
  assert.deepEqual(range('3 000 CZK/day, fakturace měsíčně'), [780000, 780000, 'CZK', 'year']);
  assert.deepEqual(range('350 000 Kč per month, bonus měsíčně'), [4200000, 4200000, 'CZK', 'year']);
  assert.deepEqual(range('350 000 CZK gross/month, měsíční bonus'), [4200000, 4200000, 'CZK', 'year']);
  for (const text of ['350 Kč/hod - 450 Kč/hod', '350 Kč/hodinu - 450 Kč/hodinu', '350 Kč/hod až 450 Kč/hod']) {
    assert.deepEqual(range(text), [350, 450, 'CZK', 'hour'], text);
  }
  assert.deepEqual(range('45 000 Kč/měsíc - 60 000 Kč/měsíc'), [540000, 720000, 'CZK', 'year']);
  // A number after the unit that is no second amount leaves the unit in place.
  assert.deepEqual(range('45 000 - 60 000 Kč/měsíc - 5 týdnů dovolené'), [540000, 720000, 'CZK', 'year']);
  assert.deepEqual(range('45 000 Kč/měsíc do 30 dnů'), [540000, 540000, 'CZK', 'year']);
  assert.deepEqual(range('3 000 Kč/den - 5 dní v týdnu'), [780000, 780000, 'CZK', 'year']);
  assert.deepEqual(range('250 Kč/hod - 8 hodin denně'), [250, 250, 'CZK', 'hour']);
  assert.notEqual(parseCompText('250 Kč/hod - 45 000 Kč/měsíc')?.max, 540000);
  assert.deepEqual(range('700 000 Kč/rok - 900 000 Kč/rok'), [700000, 900000, 'CZK', 'year']);
  assert.deepEqual(range('45 000,00 Kč měsíčně'), [540000, 540000, 'CZK', 'year']);
});

test('the first amount in crowns decides, not what follows it', () => {
  const monthly = [540000, 720000, 'CZK', 'year'];
  for (const extra of ['IČO 12345678', 'tel. 777123456', 'odměny 50 000 Kč ročně', 'přesčasy 300 Kč za hodinu', 'stravenky 150 Kč/den']) {
    assert.deepEqual(range(`45 000 - 60 000 Kč měsíčně, ${extra}`), monthly, extra);
  }
  assert.deepEqual(range('1 000 000 - 1 200 000 Kč ročně, stravenky 150 Kč za den'), [1000000, 1200000, 'CZK', 'year']);
  for (const yearly of ['240 000 Kč/ročně', '240 000 Kč (ročně)', '240 000 Kč za rok']) {
    assert.deepEqual(range(`${yearly}, výplata měsíčně`), [240000, 240000, 'CZK', 'year'], yearly);
  }
  // Bands with different periods stand for no one amount.
  assert.equal(range('Junior: 45 000 - 60 000 Kč měsíčně\nHead: 1 200 000 - 1 500 000 Kč ročně'), null);
  assert.equal(range('Junior: 45 000 - 60 000 Kč měsíčně\nHead: 280 000 - 350 000 Kč měsíčně'), null);
  assert.deepEqual(range('Junior: 45 000 - 60 000 Kč měsíčně\nSenior: 80 000 - 100 000 Kč měsíčně'), [540000, 1200000, 'CZK', 'year']);
});

test('Czech pay per day and per hour is read right after the figure', () => {
  for (const text of ['3 000 Kč za den', '3 000 Kč/den', '3 000 Kč/den hrubého', 'Výplata měsíčně, 3 000 Kč/den', 'Bonusy ročně, 3 000 Kč za den']) {
    assert.deepEqual(range(text), [780000, 780000, 'CZK', 'year'], text);
  }
  assert.deepEqual(range('3 000 - 4 000 Kč/den'), [780000, 1040000, 'CZK', 'year']);
  assert.deepEqual(range('Kč 3 000 - 4 000 / den'), [780000, 1040000, 'CZK', 'year']);
  for (const text of ['300 Kč/hod', '300 Kč/hod.', '300 Kč za hodinu', 'Výplata měsíčně, 300 CZK/hod', 'Paid monthly, 300 Kč/hod', '300 Kč/hod, výplata měsíčně']) {
    assert.deepEqual(range(text), [300, 300, 'CZK', 'hour'], text);
  }
  assert.deepEqual(range('3 000 Kč za den\nNástup ihned'), [780000, 780000, 'CZK', 'year']);
  assert.deepEqual(range('300 Kč/hod\nPraha'), [300, 300, 'CZK', 'hour']);
  assert.deepEqual(range('45 000 Kč\n8/den'), [45000, 45000, 'CZK', 'year']);
  assert.deepEqual(range('60 000 CZK / Den Haag'), [60000, 60000, 'CZK', 'year']);
  assert.deepEqual(range('45 000 Kč, 8 hodin denně'), [45000, 45000, 'CZK', 'year']);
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
