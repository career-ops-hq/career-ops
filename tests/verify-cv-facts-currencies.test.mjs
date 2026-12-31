// tests/verify-cv-facts-currencies.test.mjs — amounts in local currency units,
// local magnitude abbreviations, the decimal comma and Indian digit grouping.
//
// "99 mln zł" and "500 Kč" were not claims at all, so an invented figure passed
// the gate, and "PLN 99 mln" was read as PLN 99. A true amount failed it when the
// source spelled the number another way: "EUR 7,4m" against "EUR 7.4m", or
// "INR 1,25,000" against "INR 125,000". And "$40 bonus" was read as $40 billion.
//
// Run:  node --test tests/verify-cv-facts-currencies.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { auditClaims, metricClaims, normalizeClaim } from '../verify-cv-facts.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const SOURCE = 'Closed an acquisition at an independent valuation of PLN 30m. Revenue of PLN 7.4m. '
  + 'Gross margin 12.5%. Raised CHF 2m. Managed a $300K budget.';

const claims = (text) => [...metricClaims(text)].sort();
const invented = (text, source = SOURCE) => auditClaims(text, source).invented.sort();

test('an amount in a non-USD/EUR/GBP currency is a claim', () => {
  assert.deepEqual(claims('Valuation PLN 99m'), ['pln99m']);
  assert.deepEqual(claims('Raised SEK 2m'), ['sek2m']);
  assert.deepEqual(claims('Budget of 500 CZK'), ['czk500']);
});

test('an invented amount in such a currency is blocked', () => {
  assert.deepEqual(invented('Closed an acquisition at PLN 99m'), ['pln99m']);
  assert.deepEqual(invented('Raised SEK 2m'), ['sek2m']);
});

test('a true amount passes however it is spelled', () => {
  // Each is read as a claim: an amount no pattern reads passes too.
  assert.deepEqual(claims('wycena 30 mln zł, przychody 7,4 mln zł'), ['pln30m', 'pln7.4m']);
  assert.deepEqual(claims('2 Mio. CHF eingeworben'), ['chf2m']);
  assert.deepEqual(invented('Valuation PLN 30m'), []);
  assert.deepEqual(invented('wycena 30 mln zł'), []);
  assert.deepEqual(invented('przychody 7,4 mln zł'), []);
  assert.deepEqual(invented('2 Mio. CHF eingeworben'), []);
});

test('two currencies never compare equal', () => {
  assert.deepEqual(invented('Raised EUR 2m'), ['€2m']);
  assert.deepEqual(invented('Raised PLN 2m'), ['pln2m']);
});

test('a decimal comma is one number', () => {
  assert.deepEqual(claims('marża 12,5%'), ['12.5%']);
  assert.deepEqual(invented('marża 12,5%'), []);
  assert.deepEqual(invented('marża 5%'), ['5%']);
  assert.deepEqual(invented('przychody 7,9 mln zł'), ['pln7.9m']);
});

test('a comma before three digits is still a thousands separator', () => {
  assert.deepEqual(claims('Managed a $300,000 budget'), ['$300000']);
});

test('the first letter of the next word is not a magnitude suffix', () => {
  // Before: "$40 bonus" -> "$40b" and "$300,000 budget" -> "$300000b" (billion).
  assert.deepEqual(claims('$40 bonus'), ['$40']);
  assert.deepEqual(claims('$5 billion'), ['$5b']);
  assert.deepEqual(claims('$300K budget'), ['$300k']);
  assert.deepEqual(claims('€2m Umsatz'), ['€2m']);
});

test('ambiguous "kr" is deliberately not read as any one currency', () => {
  assert.deepEqual(claims('Budget 500 kr'), []);
});

test('the existing USD/EUR/GBP behaviour is unchanged', () => {
  assert.deepEqual(invented('Managed a $300K budget'), []);
  assert.deepEqual(invented('Managed a $900K budget'), ['$900k']);
  assert.deepEqual(claims('USD 3M'), ['$3m']);
});

test('zł and Kč are read before and after the figure', () => {
  for (const text of ['Budżet 30 zł', 'Budżet 30zł', 'Budżet zł 30', 'BUDŻET 30 ZŁ', 'Budżet 30 PLN']) {
    assert.deepEqual(claims(text), ['pln30'], text);
  }
  for (const text of ['Rozpočet 500 Kč', 'Rozpočet 500Kč', 'ROZPOČET 500 KČ', 'Rozpočet Kč 500', 'Rozpočet CZK 500']) {
    assert.deepEqual(claims(text), ['czk500'], text);
  }
  // "č" typed as "c" plus a combining caron is the same letter.
  assert.deepEqual(claims('Rozpočet 500 Kc\u030c'), ['czk500']);
});

test('a figure before a prefixed unit does not hide the amount', () => {
  for (const text of ['Q3 Kč 900 000', 'Phase 2 Kč 900 000', 'In 2023 Kč 900 000']) {
    assert.deepEqual(claims(text), ['czk900000'], text);
    assert.deepEqual(invented(text, text.replace('900', '700')), ['czk900000'], text);
  }
  assert.deepEqual(claims('<td>Kč 500</td><td>Kč 900 000</td>'), ['czk500', 'czk900000']);
});

test('a phase number or a year is not an amount, and does not back one', () => {
  for (const [text, key] of [
    ['Phase 2 zł 900000', 'pln900000'], ['Etap 2 zł 900 000', 'pln900000'], ['PHASE 2 ZŁ 900000', 'pln900000'],
    ['Phase 200 zł 900 000', 'pln900000'], ['Phase 2.1 zł 900 000', 'pln900000'], ['Project 7 zł 900 000', 'pln900000'],
    ['Phase 2 zł 3 mln', 'pln3m'], ['Phase 2 zł 40', 'pln40'], ['Phase 2 Kč 2024', 'czk2024'],
    ['Fáze 2 Kč 2024', 'czk2024'], ['Phase 2 Kč 1,234', 'czk1234'], ['w 2023 zł 900 000', 'pln900000'],
    ['Phase 2 - zł 900', 'pln900'], ['In 2023 - Kč 900 000', 'czk900000'], ['In 2023-Kč 900 000', 'czk900000'],
    ['Phase 2 CZK 900000', 'czk900000'], ['In 2023 CZK 900 000', 'czk900000'],
    ['During 2023 zł 900000', 'pln900000'], ['during 2023 Kč 900 000', 'czk900000'], ['Během 2023 Kč 900 000', 'czk900000'],
  ]) {
    assert.deepEqual(claims(text), [key], text);
  }
  assert.deepEqual(invented('Managed PLN 2', 'Phase 2 zł 900000'), ['pln2']);
  for (const [unit, code] of [['zł', 'PLN'], ['Kč', 'CZK']]) {
    const source = `During 2023 ${unit} 900000`;
    assert.deepEqual(invented(`Managed ${code} 900000`, source), [], source);
    assert.deepEqual(invented(`Managed ${code} 2023`, source), [`${code.toLowerCase()}2023`], source);
  }
  assert.deepEqual(invented('Managed PLN 200', 'Phase 200 zł 900 000'), ['pln200']);
  assert.deepEqual(invented('Managed CZK 2', 'Phase 2 Kč 900 000'), ['czk2']);
  assert.deepEqual(invented('Managed 2 Kč', 'Phase 2 CZK 900000'), ['czk2']);
  assert.deepEqual(invented('Phase 2 Kč 2024', 'Phase 2 cost 2 Kč.'), ['czk2024']);
});

test('a unit after an amount closes it, and is not read again with the next figure', () => {
  for (const [text, keys] of [
    ['Cena 30 zł 2023', ['pln30']], ['Cena 2000 zł 40 gr', ['pln2000']], ['Phase 2 cost 2 Kč.', ['czk2']],
    ['Phase 2 zł', ['pln2']], ['Phase 2 zł\n900000', ['pln2']], ['300 zł 900 000', ['pln300']],
    ['Cena 2Kč 900 000', ['czk2']], ['Phase 2zł 900 000', ['pln2']],
    ['Charged 30 zł 5000 times', ['pln30']], ['Ceny od 2000 zł 5000 razy', ['pln2000']],
    ['Paid in 30 zł 5000 times', ['pln30']],
    ['Cost per step 2 Kč 40 hal', ['czk2']], ['Step 2 Kč 40 hal', ['czk2']], ['Phase 2 zł 40 gr', ['pln2']],
    ['Step 2 Kč 40 HAL', ['czk2']], ['Phase 2 zł 40 GR', ['pln2']], ['Phase 2 zł 40 Groszy', ['pln2']], ['Fáze 2 Kč 40 HALÉŘŮ', ['czk2']],
    ['Cost per step 2 zł 5000 times', ['pln2']], ['COST PER STEP 2 ZŁ 5000', ['pln2']], ['PHASE 2 ZŁ 40 EUROS', ['pln2']],
    ['30 zł 4000 zł', ['pln30', 'pln4000']], ['30 zł 4000 CZK', ['czk4000', 'pln30']],
    ['Phase 2 zł 4000 CZK', ['czk4000', 'pln2']], ['Phase 2 zł 4000 €', ['pln2']],
    ['Phase 2 zł 3 mln Kč', ['czk3m', 'pln2']],
    ['30 zł 40 zł 50 zł', ['pln30', 'pln40', 'pln50']], ['Kč 30 Kč 40 Kč 50', ['czk30', 'czk40', 'czk50']],
  ]) {
    assert.deepEqual([...claims(text)].sort(), [...keys].sort(), text);
  }
  assert.deepEqual(invented('Managed PLN 5000', 'Charged 30 zł 5000 times'), ['pln5000']);
  assert.deepEqual(invented('Charged PLN 30', 'Charged 30 zł 5000 times'), []);
  assert.deepEqual(invented('Managed PLN 5000', 'COST PER STEP 2 ZŁ 5000'), ['pln5000']);
  assert.deepEqual(invented('Managed CZK 40', 'Phase 2 Kč 40 HAL'), ['czk40']);
  assert.deepEqual(invented('Managed PLN 4000', '30 zł 4000 CZK'), ['pln4000']);
});

test('a figure with its own currency leaves the unit to the next one', () => {
  for (const [text, keys] of [
    ['EUR 500 CZK 12 500', ['czk12500', '€500']], ['EUR 500 zł 900', ['pln900', '€500']], ['€500 Kč 900', ['czk900', '€500']],
    ['EUR 12,500 zł 900', ['pln900', '€12500']], ['$5 mln Kč 120 mln', ['$5m', 'czk120m']], ['PLN 30 CZK 180', ['czk180', 'pln30']],
    ['CZK 500 CZK 900', ['czk500', 'czk900']], ['30 zł CZK 4000', ['czk4000', 'pln30']], ['30 CZK 2023', ['czk30']],
    ['500 EUR, 12 500 Kč', ['czk12500', '€500']],
    // A figure inside a label does not start the row.
    ['Q3 EUR 500 Kč 900', ['czk900', '€500']], ['B2B EUR 500 zł 900', ['pln900', '€500']], ['Q3 2023 zł 900 000', ['pln900000']],
    // A year is one only in a date.
    ['Paid 2000 EUR 900 Kč 40 zł', ['czk900', 'pln40', '€2000']], ['W grudniu 2023 zł 900 000', ['pln900000']], ['V prosinci 2023 Kč 900', ['czk900']], ['Dez. 2023 zł 900', ['pln900']],
    // The row starts with a figure, so each unit closes the figure before it.
    ['500 EUR 900 Kč 40 zł', ['czk900', 'pln40', '€500']], ['500-EUR 900 Kč 40 zł', ['czk900', 'pln40', '€500']],
    ['500 EUR - 900 Kč - 40 zł', ['czk900', 'pln40', '€500']], ['500 € 900 Kč', ['czk900']], ['5 USD 2m zł', ['$5', 'pln2m']],
    ['3 mln PLN 500 zł 900 Kč', ['czk900', 'pln3m', 'pln500']],
  ]) {
    assert.deepEqual([...claims(text)].sort(), [...keys].sort(), text);
  }
  // Only zł and Kč are compared: the reading of EUR with a year or a count in
  // front of it ("2023 EUR", "12. EUR") is older than these units, and is not asserted.
  for (const [text, keys] of [
    ['In 2023 EUR 500 zł 900', ['pln900']], ['Phase 2 EUR 500 zł 900', ['pln900']], ['Phase 2 - EUR 500 zł 900', ['pln900']],
    ['EUR 500 - zł 900', ['pln900']], ['EUR 500-zł 900', ['pln900']],
    ['We hired 12. EUR 500 zł 900', ['pln900']], ['Team of 12, EUR 500 zł 900', ['pln900']], ['We hired 12. zł 700 mln CHF reserves', ['pln700m']],
    ['1 EUR 2 EUR 3 EUR 4 EUR 5 EUR 6 EUR 7 EUR 8 EUR 9 Kč 10 zł', ['czk9', 'pln10']],
    ['Phase 2 zł 12 Kč 700', ['czk700', 'pln12']], ['Phase 2 zł 12, zł 700', ['pln12', 'pln700']], ['In 2023 Kč 12 € 700', ['czk12']], ['In 2023 zł 12 mln - EUR 700', ['pln12m']],
  ]) {
    assert.deepEqual(claims(text).filter((key) => /^(?:pln|czk)/.test(key)), keys, text);
  }
  assert.deepEqual(claims(`${'7 EUR '.repeat(39)}9 Kč 10 zł`).filter((key) => /^(?:pln|czk)/.test(key)), ['czk9', 'pln10']);
  for (const source of ['500 EUR 900 Kč 40 zł', '500-EUR 900 Kč 40 zł', '500 EUR 900 CZK', 'Paid 2000 EUR 900 Kč 40 zł']) {
    assert.deepEqual(invented('Managed EUR 900', source), ['€900'], source);
  }
  for (const source of ['Q3 EUR 500 Kč 900', 'COVID-19 EUR 500 zł 900', '#3 EUR 500 zł 900', '24/7 EUR 500 zł 900', 'Q3 2023 EUR 500 zł 900', 'December 2023 EUR 500 zł 900', 'Mrz. 2023 EUR 500 zł 900', 'Jänner 2023 EUR 500 zł 900', 'Paź. 2023 EUR 500 zł 900']) {
    assert.deepEqual(invented('Managed EUR 500', source), [], source);
    assert.deepEqual(invented('Managed PLN 500', source), ['pln500'], source);
  }
  assert.deepEqual(invented('Managed PLN 900', 'December 2023 EUR 500 zł 900'), []);
  for (const source of ['EUR 500 zł 900', 'In 2023 EUR 500 zł 900', 'EUR 500 - zł 900']) {
    assert.deepEqual(invented('Managed PLN 900', source), [], source);
    assert.deepEqual(invented('Managed PLN 500', source), ['pln500'], source);
  }
});

test('mln and Mio after one currency are not read again with the next', () => {
  for (const [text, keys] of [
    ['Raised EUR 2 Mio. CHF 3', ['chf3', '€2m']], ['€2 Mio. CHF 3', ['chf3', '€2m']], ['EUR 1,5 mln PLN 8 mln', ['pln8m', '€1.5m']],
    ['Raised EUR 2 Mio. - CHF 3', ['chf3', '€2m']], ['Raised EUR 2 Mio.-CHF 3', ['chf3', '€2m']],
    ['Raised 2 Mio. CHF', ['chf2m']], ['Raised 2 Mio. - CHF', ['chf2m']],
    // The next currency may only start the next sentence.
    ['Raised zł 2 mln. CHF reserves were unchanged', ['pln2m']], ['Raised EUR 2 mln. Kč reserves were unchanged', ['€2m']],
    ['Raised €2 mln. Dollars were scarce', ['€2m']], ['Raised EUR 500. Kč reserves were unchanged', ['€500']],
    ['Paid 12 EUR 500. Kč reserves were unchanged', ['€12', '€500']],
    ['Raised 2 mln. CHF reserves were unchanged', []], ['Phase 2 zł 3 mln. CHF reserves were unchanged', ['pln3m']],
    ['Budżet 2 mln. zł rocznie', ['pln2m']], ['Umsatz 2 Mio. CHF', ['chf2m']],
    ['Closed in 2023. Kč reserves were unchanged', []], ['Cena 500,- Kč', ['czk500']],
  ]) {
    assert.deepEqual([...claims(text)].sort(), [...keys].sort(), text);
  }
  assert.ok(claims('Raised 2 Mio. CHF 3 times').includes('chf2m'));
  assert.deepEqual(invented('Managed CHF 2m', 'In 2023 EUR 2 Mio. CHF 3'), ['chf2m']);
  assert.deepEqual(invented('Managed CHF 2m', 'Raised zł 2 mln CHF 3'), ['chf2m']);
  assert.deepEqual(invented('Managed PLN 700m', '12 PLN 700 mln Kč'), ['pln700m']);
  assert.deepEqual(invented('Managed €700m', '12 € 700 mln Kč'), ['€700m']);
  assert.deepEqual(invented('Managed CHF 2m', 'Raised EUR 2 Mio. CHF 3'), ['chf2m']);
  assert.deepEqual(invented('Managed CHF 2m', 'Raised EUR 2 Mio. - CHF 3'), ['chf2m']);
});

test('a row of mln amounts is read with the right currencies, before or after the figures', () => {
  const units = { 'zł': 'pln', 'Kč': 'czk', CZK: 'czk', PLN: 'pln', EUR: '€', CHF: 'chf' };
  const rows = [['12 mln', '12m'], ['700 Mio.', '700m'], ['5 mln', '5m']];
  for (const a of Object.keys(units)) {
    for (const b of Object.keys(units)) {
      for (const separator of [' ', ', ', ' - ']) {
        const order = [a, b, a];
        const keys = [...new Set(rows.map(([, key], i) => units[order[i]] + key))].sort();
        const before = rows.map(([figure], i) => `${order[i]} ${figure}`).join(separator);
        const after = rows.map(([figure], i) => `${figure} ${order[i]}`).join(separator);
        for (const text of [before, after, `Raised ${before} overall`]) assert.deepEqual(claims(text), keys, text);
        if (/zł|Kč|CZK/.test(a)) assert.deepEqual(claims(`Phase 2 ${before}`), keys, `Phase 2 ${before}`);
      }
    }
  }
});

test('a unit is read only as a whole word, and only once', () => {
  assert.deepEqual(claims('Zapłacono 30 złomu'), []);
  assert.deepEqual(claims('Rozpočet 500 Kčs'), []);
  // 30 złoty and 40 groszy, not 40 zł.
  assert.deepEqual(claims('Cena 30 zł 40 gr'), ['pln30']);
  assert.deepEqual(claims('Cena 3 mln zł 40 gr'), ['pln3m']);
  assert.deepEqual(claims('Cena 30 zł 2023 r.'), ['pln30']);
  assert.deepEqual(claims('Cena 30 zł\n5 rund'), ['pln30']);
  assert.deepEqual(claims('PLN 5 mlnowy, EUR 5 miodu'), ['pln5', '€5']);
});

test('mln and Mio are a million, on either side of the currency', () => {
  for (const text of ['PLN 7,4 mln', '7,4 mln PLN', '7,4 mln zł', '7,4mln zł', '7,4 MLN ZŁ', 'zł 7,4 mln']) {
    assert.deepEqual(claims(text), ['pln7.4m'], text);
  }
  for (const text of ['EUR 2 Mio.', '2 Mio. EUR', '2 Mio EUR', '2 Mio. Euro', '€2 Mio.', '€2 mln', 'EUR 2 million']) {
    assert.deepEqual(claims(text), ['€2m'], text);
  }
  assert.deepEqual(claims('1,5 mln Kč'), ['czk1.5m']);
});

test('a local magnitude cannot be backed by the bare figure', () => {
  assert.deepEqual(invented('Budżet PLN 99 mln', 'Budżet PLN 99'), ['pln99m']);
  assert.deepEqual(invented('Umsatz EUR 2 Mio.', 'Umsatz EUR 2'), ['€2m']);
  assert.deepEqual(invented('Budżet 99 zł', 'Budżet 99 mln zł'), ['pln99']);
});

test('a no-break space, a narrow one and a line wrap separate like a space', () => {
  for (const space of ['\u00a0', '\u202f', '\u2009', '\n']) {
    assert.deepEqual(claims(`Przychody 7,4${space}mln${space}zł`), ['pln7.4m'], JSON.stringify(space));
    assert.deepEqual(claims(`Obrat 500${space}Kč`), ['czk500'], JSON.stringify(space));
  }
  assert.deepEqual(claims('Budżet 1\u00a0234\u00a0567 zł'), ['pln1234567']);
});

test('both ends of a range in a local unit are claims', () => {
  assert.deepEqual(claims('Wzrost from 30 to 40 mln zł'), ['pln30m', 'pln40m']);
  assert.deepEqual(claims('Wzrost from 30 mln zł to 40 mln zł'), ['pln30m', 'pln40m']);
});

test('zł, Kč and the other currencies never compare equal', () => {
  const amounts = ['500 zł', '500 Kč', '500 EUR', '500 SEK', '$500', 'INR 500'];
  for (const target of amounts) {
    for (const source of amounts) {
      assert.equal(invented(`Budget ${target}`, `Budget ${source}`).length, target === source ? 0 : 1, `${target} / ${source}`);
    }
  }
});

test('Indian and Western grouping of one amount compare equal, both directions', () => {
  for (const [indian, western] of [
    ['INR 1,25,000', 'INR 125,000'],
    ['₹12,34,567', '₹1,234,567'],
    ['1,00,00,000 INR', '10,000,000 INR'],
    ['INR 1,25,000.50', 'INR 125,000.50'],
    ['₹1,25,000', 'INR 125000'],
    ['INR १,२५,०००', 'INR 125,000'],
  ]) {
    for (const end of [' deal', '.', ', then more']) {
      assert.deepEqual(invented(`Closed ${indian}${end}`, `A ${western} deal`), [], `${indian}${end}`);
      assert.deepEqual(invented(`Closed ${western}${end}`, `A ${indian} deal`), [], `${western}${end}`);
    }
  }
});

test('unequal grouped amounts stay unequal', () => {
  assert.deepEqual(invented('Closed INR 1,25,000', 'Closed INR 12,500'), ['₹125000']);
  assert.deepEqual(invented('Closed INR 1,25,000', 'Closed INR 1,250,000'), ['₹125000']);
  assert.deepEqual(invented('Closed INR 1,25,000', 'Closed INR 1.25'), ['₹125000']);
  assert.deepEqual(invented('Closed INR 1,25,000', 'Closed USD 125,000'), ['₹125000']);
  assert.deepEqual(invented('Closed INR 1,25,000.50', 'Closed INR 125,000'), ['₹125000.50']);
});

test('a number that fits no grouping is still a claim, and matches no well-formed one', () => {
  for (const number of ['1,25,00', '12,5,000', '1,2,3', '1,25,000,50']) {
    const digits = number.replace(/,/g, '');
    assert.equal(claims(`Closed INR ${number}`).length, 1, number);
    assert.equal(invented(`Closed INR ${number}`, `Closed INR ${digits}, INR 125,000 and INR 1.25`).length, 1, number);
  }
  assert.equal(normalizeClaim('1,2,34,567'), '1 2 34567');
  assert.equal(claims('EUR 1.5,25').includes('€1.5.25'), false);
  // Two sentences, not CHF 125,000.
  assert.equal(claims('Reached 125,000. CHF grants followed').includes('chf125000'), false);
});

test('a decimal comma in an amount keeps its precision', () => {
  assert.deepEqual(claims('EUR 7,4m'), ['€7.4m']);
  assert.deepEqual(claims('7,45 EUR'), ['€7.45']);
  assert.deepEqual(claims('EUR 1.234,56'), ['€1234.56']);
  assert.deepEqual(claims('1 234,56 zł'), ['pln1234.56']);
  assert.deepEqual(invented('EUR 7,4m', 'EUR 74m and EUR 7m and EUR 4m'), ['€7.4m']);
  assert.deepEqual(invented('EUR 7,45', 'EUR 7,4'), ['€7.45']);
  assert.equal(normalizeClaim('1,25 million'), '1 25 million');
});

test('a word after a dollar amount is not a magnitude, whatever letter it starts with', () => {
  for (const word of ['bonus', 'budget', 'billing', 'Kafka', 'monthly', 'milestone', 'mileage', 'military', 'Critical']) {
    assert.deepEqual(claims(`$40 ${word}`), ['$40'], word);
    assert.deepEqual(invented(`$40 ${word}`, '$40 billion'), ['$40'], word);
  }
  assert.deepEqual(claims('Saved $40\nBuilt a tool'), ['$40']);
});

test('a size written onto the currency word is kept', () => {
  for (const word of ['kilodollars', 'Kilodollar', 'kiloeuros', 'kilopounds', 'kilobucks', 'kUSD', 'KEUR', 'megadollars', 'megabucks', 'MUSD', 'mEUR', 'MMUSD', 'mnUSD', 'BUSD', 'bnEUR']) {
    const key = `$40${word[0].toLowerCase()}`;
    assert.deepEqual(claims(`Saved $40 ${word}`), [key], word);
    assert.deepEqual(invented(`Saved $40 ${word}`, 'Saved $40'), [key], word);
  }
  for (const word of ['Kafka', 'Kubernetes', 'kilometres', 'kilobytes', 'megabytes', 'MRR', 'bucket']) {
    assert.deepEqual(claims(`Saved $40 ${word}`), ['$40'], word);
  }
});

test('a magnitude after a symbol is not dropped, however it is written', () => {
  // Without its suffix each of these would be backed by a bare $40.
  // A thousand and a milliard keep the key main gives them, which no $40 backs.
  const words = ('mila mille milliers millares miles migliaia Md Mds mdd mdp mkr mlrd mld Mrd. mia. mi mln mn mm mil mill '
    + 'milijun millia milyon miliony millón millió miliardi miljard Milliarden bn bln bi bil bin Bio. BB bilhões billones').split(' ');
  for (const word of words) {
    const key = `€40${word[0].toLowerCase()}`;
    for (const spelled of [word, word.toUpperCase()]) {
      assert.deepEqual(claims(`Closed €40 ${spelled} deal`), [key], spelled);
      assert.deepEqual(invented(`Closed €40 ${spelled} deal`, 'Closed €40'), [key], spelled);
    }
  }
  for (const [text, key] of [
    ['$40b', '$40b'], ['$40 B', '$40b'], ['$40bn', '$40b'], ['$40 bn', '$40b'], ['$40 Billion', '$40b'], ['$40 bil.', '$40b'],
    ['$40mm', '$40m'], ['$40 MM', '$40m'], ['$40 millions', '$40m'], ['$40 MILLION', '$40m'], ['$40 mil', '$40m'],
    ['€40 Millionen', '€40m'], ['€40 millones', '€40m'], ['€40 milhões', '€40m'], ['€40 miljoen', '€40m'],
    ['₹40 Crore', '₹40cr'], ['₹40 Crs', '₹40cr'], ['₹40 L', '₹40l'],
  ]) {
    assert.deepEqual(claims(`Closed ${text} deal`), [key], text);
    assert.deepEqual(invented(`Closed ${text} deal`, `Closed ${text[0]}40`), [key], text);
  }
});

test('an allow_metrics entry clears the amount in any of its spellings', () => {
  const allowing = (text, entry) => auditClaims(text, '', { allow_metrics: [entry] }).invented;
  assert.deepEqual(allowing('Przychody 7,4 mln zł', 'PLN 7.4m'), []);
  assert.deepEqual(allowing('Closed INR 1,25,000', '₹125,000'), []);
  assert.deepEqual(allowing('Closed INR 1,25,000', 'INR 1,25,000'), []);
  assert.deepEqual(allowing('Przychody 7,4 mln zł', '7,4 mln Kč'), ['pln7.4m']);
});

test('an amount does not cross a blank line or a new bullet', () => {
  for (const [unit, code] of [['CHF', 'chf'], ['zł', 'pln'], ['Kč', 'czk']]) {
    const cost = 'Reduced yearly costs by 7,4 mln';
    const reserves = `${unit} reserves were managed by another team.`;
    for (const source of [
      `${cost}\n\n${reserves}`, `${cost}\r\n\r\n${reserves}`, `${cost}\n \n${reserves}`,
      `- ${cost}\n- ${reserves}`, `* ${cost}\n* ${reserves}`, `- ${cost}\n\n- ${reserves}`, `1. ${cost}\n2. ${reserves}`,
      `<li>${cost}</li>\n<li>${reserves}</li>`,
      `\\item ${cost}\n\\item ${reserves}`, `\\resumeItem{${cost}}\n  \\resumeItem{${reserves}}`,
      // Items and paragraphs can share a source line.
      `\\item ${cost} \\item ${reserves}`, `\\resumeItem{${cost}}\\resumeItem{${reserves}}`, `${cost}\\par ${reserves}`,
    ]) {
      assert.deepEqual(invented(`Reduced costs by 7,4 mln ${unit}`, source), [`${code}7.4m`], source);
    }
    // A line wrap inside one paragraph is still a space.
    assert.deepEqual(invented(`Reduced costs by 7,4 mln ${unit}`, `${cost}\n${reserves}`), []);
  }
});

test('a unit does not take a figure from another paragraph or bullet, on either side', () => {
  for (const [source, target, key] of [
    ['- Team of 500\n- Kč reserves', '500 Kč', 'czk500'], ['Team of 500\n\nCZK reserves', '500 CZK', 'czk500'],
    ['Budget in zł\n\n500 users', '500 zł', 'pln500'], ['1. Budget in zł\n2. Kubernetes', '2 zł', 'pln2'],
    ['Budget PLN 99\n\nmln users', 'PLN 99 mln', 'pln99m'],
    // Nor does the other end of what looks like a range.
    ['- Hired 30\n- 500 zł budget', '30 zł', 'pln30'], ['Hired 30\n\n→ 500 zł budget', '30 zł', 'pln30'],
  ]) {
    assert.deepEqual(invented(target, source), [key], source);
  }
  // The figure keeps the unit it has in its own paragraph.
  assert.deepEqual(claims('Budget PLN 99\n\nmln subscribers').filter((key) => key.startsWith('pln')), ['pln99']);
  assert.deepEqual(claims('- Paid 500 zł\n- 900 Kč'), ['czk900', 'pln500']);
  assert.deepEqual(claims('- EUR 500\n- zł 900'), ['pln900', '€500']);
});

test('a spelled number does not cross a blank line or a new bullet', () => {
  for (const [source, sum, own] of [
    ['Raised twenty\n\nfive zł', 'pln25', 'pln5'], ['\\item Raised twenty \\item five Kč', 'czk25', 'czk5'],
    ['Budget in zł twenty\n\nfive offices', 'pln25', 'pln20'], ['Raised two\n\nhundred zł', 'pln200', null],
    ['Chose one\n\nhundred zł', 'pln100', null],
  ]) {
    const found = claims(source);
    assert.ok(!found.includes(sum), `${source}: ${found}`);
    if (own) assert.ok(found.includes(own), `${source}: ${found}`);
  }
  // A line wrap inside one paragraph still reads as one number.
  assert.deepEqual(claims('Raised twenty\nfive zł'), ['pln25']);
  assert.deepEqual(claims('Raised two\nhundred zł'), ['pln200']);
});

test('a commented-out LaTeX item is still a comment', () => {
  const source = '\\begin{document}\n\\item Raised 500 zł % \\item Raised 900 zł\n%\\item Raised 700 Kč\n\\end{document}';
  assert.deepEqual(claims(source), ['pln500']);
});

// ────────────────────────────────────────────────────────────────── the CLI gate

function run(source, generated) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'career-ops-currencies-'));
  try {
    writeFileSync(join(dataRoot, 'cv.md'), `# CV\n\n- ${source}\n`);
    writeFileSync(join(dataRoot, 'generated.md'), `# CV\n\n- ${generated}\n`);
    const r = spawnSync(process.execPath, [join(ROOT, 'verify-cv-facts.mjs'), join(dataRoot, 'generated.md'), '--json'], {
      cwd: dataRoot,
      encoding: 'utf-8',
      timeout: 60_000,
      env: { ...process.env, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_DATA_DIR: '' },
    });
    assert.equal(r.error, undefined, `spawn failed: ${r.error?.message}`);
    return r;
  } finally {
    rmSync(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('the CLI passes restated local amounts and blocks inflated ones', () => {
  const source = 'Revenue of PLN 7.4m, a CZK 500 fee and an INR 125,000 grant.';
  const ok = run(source, 'Revenue of 7,4 mln zł, a 500 Kč fee and an INR 1,25,000 grant.');
  assert.equal(ok.status, 0, describeSpawn(ok));
  const bad = run(source, 'Revenue of 9,4 mln zł, a 900 Kč fee and an INR 12,50,000 grant.');
  assert.equal(bad.status, 1, describeSpawn(bad));
  assert.deepEqual(JSON.parse(bad.stdout).invented.sort(), ['czk900', 'pln9.4m', '₹1250000']);
});
