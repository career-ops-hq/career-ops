// tests/salary-plural-periods.test.mjs — a plural amount takes a plural
// adjective: "R$ 8.000 mensais", "2 500 € bruts mensuels", "2.000 € lordi
// mensili". Only the Spanish "mensuales" was read, so the other three were kept
// as yearly pay, twelve times too low.
// Run: node --test tests/salary-plural-periods.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText } from '../lib/comp-fields.mjs';
import { compensationPeriod } from '../providers/_salary-text.mjs';

const range = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.currency, p.period];
};

const MONTHLY = [
  ['R$ 8.000 - R$ 10.000 mensais', [96000, 120000, 'BRL', 'year']],
  ['R$ 8.000,00 brutos mensais', [96000, 96000, 'BRL', 'year']],
  ['2 300 - 2 600 € bruts mensuels', [27600, 31200, 'EUR', 'year']],
  ['1.800 - 2.200 € netti mensili', [21600, 26400, 'EUR', 'year']],
  ['2.000 euro lordi mensili', [24000, 24000, 'EUR', 'year']],
  ['1.500 € líquidos mensais', [18000, 18000, 'EUR', 'year']],
  ['2.000 € brutos mensuales', [24000, 24000, 'EUR', 'year']],
  ['40 ore settimanali, 2.000 € netti mensili', [24000, 24000, 'EUR', 'year']],
  ['Contratto 2027: 1.800 € - 2.200 € mensili', [21600, 26400, 'EUR', 'year']],
  ['BRL 8.000 - BRL 10.000 mensais', [96000, 120000, 'BRL', 'year']],
  ['EUR 1.800 - EUR 2.200 lordi mensili', [21600, 26400, 'EUR', 'year']],
  ['Entreprise de 1000 salariés : 2 500 € bruts mensuels', [30000, 30000, 'EUR', 'year']],
  ['Entreprise de 1 000 salariés : 2 500 € bruts mensuels', [30000, 30000, 'EUR', 'year']],
  ['Stage: 400 € mensili, inizio 2027', [4800, 4800, 'EUR', 'year']],
  ['2.000 € mensili, sede 20100 Milano', [24000, 24000, 'EUR', 'year']],
  ['2.000 € mensili, Via Roma 1, 20100 MILANO', [24000, 24000, 'EUR', 'year']],
  ['2.000 € mensili, sede 20100\tMilano', [24000, 24000, 'EUR', 'year']],
  ['900 € mensais, 4795-123 Lordelo', [10800, 10800, 'EUR', 'year']],
  ['75008 Paris, 2 500 € bruts mensuels', [30000, 30000, 'EUR', 'year']],
  ['900 € líquidos mensais, 8000-123 Faro', [10800, 10800, 'EUR', 'year']],
];

for (const [text, expected] of MONTHLY) {
  test(`"${text}" is monthly pay`, () => {
    assert.equal(compensationPeriod(text), 'monthly');
    assert.deepEqual(range(text), expected);
    assert.equal(parseCompText(text).statedPeriod, 'month');
  });
}

for (const text of ['2.000 € mensili, premio 1.000 €', 'Premio 1.000 €, 2.000 € mensili']) {
  test(`"${text}" is monthly pay with a bonus`, () => {
    assert.equal(compensationPeriod(text), 'monthly');
  });
}

// None of these figures is a postcode, so the vouchers do not make the pay monthly.
for (const pay of ['RAL 30000 Milano', 'Retribuzione annua lorda: 32500 Milano', '30000 Lordi', '30000 Fissi', '30000 FISSI', '30000 Totali', '30000 Fixes', '30000 BRUTTO', '30000 Annuali', '30000 Annuels', '30000 GBP', '30000 EUR', '32500\nBonus']) {
  test(`"${pay}" beside monthly vouchers is not monthly pay`, () => {
    assert.notEqual(compensationPeriod(`${pay}, buoni pasto 150 € mensili`), 'monthly');
  });
}

// The word belongs to the pay only right after its figure. A payroll note, a perk,
// a perk's own amount or a day count is monthly without making the pay monthly.
const YEARLY = [
  ['R$ 120.000 anuais, pagamentos mensais', [120000, 120000, 'BRL', 'year']],
  ['45 000 € bruts annuels, versements mensuels', [45000, 45000, 'EUR', 'year']],
  ['60.000 € annui lordi in 14 rate mensili', [60000, 60000, 'EUR', 'year']],
  ['60.000 €, buoni pasto mensili', [60000, 60000, 'EUR', 'year']],
  ['60.000 €, 2 giorni mensili di smart working', [60000, 60000, 'EUR', 'year']],
  ['60.000 - 70.000 €, buoni pasto da 150 € mensili', [60000, 70000, 'EUR', 'year']],
  ['45.000 - 60.000 € annui, buoni pasto: 150 € mensili', [45000, 60000, 'EUR', 'year']],
  ['45 000 €, prime de 200 € mensuels', [45000, 45000, 'EUR', 'year']],
  ['EUR 60.000 - EUR 70.000, buoni pasto da EUR 150 mensili', [60000, 70000, 'EUR', 'year']],
  ['RAL €30.000, 150 € mensili di buoni pasto', [30000, 30000, 'EUR', 'year']],
  ['RAL €30.000, 14 mensili', [30000, 30000, 'EUR', 'year']],
  ['RAL €60.000 - 70.000, 1000 dipendenti, buoni pasto da 150 € mensili', [60000, 70000, 'EUR', 'year']],
  ['Buoni pasto 8 € mensili; RAL 30.000 - 40.000 €', [30000, 40000, 'EUR', 'year']],
  ['Ticket restaurant 9 € mensuels, salaire 40 000 €', [40000, 40000, 'EUR', 'year']],
  ['Premio 500 € mensili, RAL €30.000', [30000, 30000, 'EUR', 'year']],
  ['Premio 500 € mensili, RAL 30k €', [30000, 30000, 'EUR', 'year']],
  ['Buoni pasto 150 € mensili. RAL 45.000 - 60.000 €', [45000, 60000, 'EUR', 'year']],
  ['Buoni pasto 150 € mensili, 30000 Euro', [30000, 30000, 'EUR', 'year']],
  ['Retribuzione: 30000\nBuoni pasto 150 EUR mensili', [30000, 30000, 'EUR', 'year']],
];

for (const [text, expected] of YEARLY) {
  test(`"${text}" stays yearly pay`, () => {
    assert.deepEqual(range(text), expected);
  });
}
