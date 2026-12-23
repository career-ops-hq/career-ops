// parseCompText reads a cap or a floor written in the posting's language:
// "bis zu 60.000 €", "jusqu'à 55 k€", "ab 50.000 €". advertised_comp is
// copied verbatim from the JD, so the words arrive in the posting's language.
// Those words are everyday ones ("ab sofort", "desde casa", "bis zu 30 Tage
// Urlaub"), so unlike the English forms they count only directly before the
// figure.
// Run: node --test tests/comp-fields-local-cap-floor.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText } from '../lib/comp-fields.mjs';

const flat = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.currency, p.upTo, p.floorOnly];
};

test('a cap in the posting language is an up-to figure, not a fixed pay', () => {
  assert.deepEqual(flat('bis zu 60.000 €'), [null, 60000, 'EUR', true, false]);
  assert.deepEqual(flat('Bis zu 60.000 € pro Jahr'), [null, 60000, 'EUR', true, false]);
  assert.deepEqual(flat('jusqu’à 55 k€'), [null, 55000, 'EUR', true, false]);
  assert.deepEqual(flat("jusqu'à 55 k€"), [null, 55000, 'EUR', true, false]);
  assert.deepEqual(flat('hasta 50.000 € al año'), [null, 50000, 'EUR', true, false]);
  assert.deepEqual(flat('fino a 50.000 €'), [null, 50000, 'EUR', true, false]);
  assert.deepEqual(flat('até R$ 10.000 por mês'), [null, 120000, 'BRL', true, false]);
  assert.deepEqual(flat('tot € 5.000 per maand'), [null, 60000, 'EUR', true, false]);
  assert.deepEqual(flat('maximaal 60.000 €'), [null, 60000, 'EUR', true, false]);
});

test('a floor in the posting language is a floor-only figure, not a fixed pay', () => {
  assert.deepEqual(flat('ab 50.000 € brutto jährlich'), [50000, null, 'EUR', false, true]);
  assert.deepEqual(flat('à partir de 45 k€'), [45000, null, 'EUR', false, true]);
  assert.deepEqual(flat('desde 40.000 €'), [40000, null, 'EUR', false, true]);
  assert.deepEqual(flat('a partire da 40.000 €'), [40000, null, 'EUR', false, true]);
  assert.deepEqual(flat('vanaf € 4.000 per maand'), [48000, null, 'EUR', false, true]);
  assert.deepEqual(flat('ten minste 40.000 €'), [40000, null, 'EUR', false, true]);
  assert.deepEqual(flat('mindestens 50.000 €'), [50000, null, 'EUR', false, true]);
});

test('the word counts only directly before the pay figure', () => {
  // "ab sofort" is starting now, "desde casa" is from home, "bis zu 30 Tage
  // Urlaub" a holiday allowance: the figure is a fixed pay.
  assert.deepEqual(flat('Vollzeit ab sofort, 60.000 €'), [60000, 60000, 'EUR', false, false]);
  assert.deepEqual(flat('ab sofort 60.000 €'), [60000, 60000, 'EUR', false, false]);
  assert.deepEqual(flat('Homeoffice desde casa, 40.000 €'), [40000, 40000, 'EUR', false, false]);
  assert.deepEqual(flat('bis zu 30 Tage Urlaub, 60.000 €'), [60000, 60000, 'EUR', false, false]);
  assert.deepEqual(flat('ab 01.01.2027, 50.000 €'), [50000, 50000, 'EUR', false, false]);
});

test('a currency sign may stand between the word and the figure', () => {
  assert.deepEqual(flat('bis zu € 60.000'), [null, 60000, 'EUR', true, false]);
  assert.deepEqual(flat('ab € 50.000'), [50000, null, 'EUR', false, true]);
  assert.deepEqual(flat('vanaf € 4.000'), [4000, null, 'EUR', false, true]);
});

test('the English forms still read the whole text, as before', () => {
  assert.deepEqual(flat('up to €60k'), [null, 60000, 'EUR', true, false]);
  assert.deepEqual(flat('from 50.000 €'), [50000, null, 'EUR', false, true]);
});

test('a punctuation mark or quote before the word still reads the cue', () => {
  assert.deepEqual(flat('Gehalt:ab 50.000 €'), [50000, null, 'EUR', false, true]);
  assert.deepEqual(flat('Gehalt /ab 50.000 €'), [50000, null, 'EUR', false, true]);
  assert.deepEqual(flat('«dès 50 000 €'), [50000, null, 'EUR', false, true]);
  assert.deepEqual(flat("Salaire,jusqu'à 55 k€"), [null, 55000, 'EUR', true, false]);
});

test('au mieux ("at best") is a cap, not a floor', () => {
  assert.deepEqual(flat('au mieux 60.000 €'), [null, 60000, 'EUR', true, false]);
});

test('a word of a removed schedule does not become a pay cue', () => {
  // "bis zu 40 Stunden pro Woche" is the schedule; stripping it must not leave
  // its "bis zu" glued in front of the salary.
  assert.deepEqual(flat('bis zu 40 Stunden pro Woche\n60.000 €'), [60000, 60000, 'EUR', false, false]);
  assert.deepEqual(flat('ab 40 Stunden pro Woche\n60.000 €'), [60000, 60000, 'EUR', false, false]);
  // A cue written after the schedule still counts.
  assert.deepEqual(flat('bis zu 40 Stunden pro Woche\nbis zu 60.000 €'), [null, 60000, 'EUR', true, false]);
});

test('a word of a removed bonus does not become a pay cue', () => {
  // "5.000 € Einstiegsprämie" is the bonus; stripping it must not leave its
  // "ab" or "höchstens" glued in front of the salary.
  assert.deepEqual(flat('ab 5.000 € Einstiegsprämie\n60.000 €'), [60000, 60000, 'EUR', false, false]);
  assert.deepEqual(flat('höchstens 5.000 € Einstiegsprämie\n60.000 €'), [60000, 60000, 'EUR', false, false]);
  // A cue written after the bonus still counts.
  assert.deepEqual(flat('5.000 € Einstiegsprämie ab 60.000 €'), [60000, null, 'EUR', false, true]);
});

test('an opening quotation mark before the cue still counts', () => {
  assert.deepEqual(flat('Gehalt \u201eab 50.000 \u20ac\u201c'), [50000, null, 'EUR', false, true]);
  assert.deepEqual(flat('Gehalt \u201ebis zu 60.000 \u20ac\u201c'), [null, 60000, 'EUR', true, false]);
  assert.deepEqual(flat("Salaire 'ab 50.000 \u20ac'"), [50000, null, 'EUR', false, true]);
});

test('the band consistency check reads a range across a removed bonus span', () => {
  // Both segments are ranges; the first is yearly, the second monthly, so the
  // two cannot be one posting's alternatives. The sentinel left by the bonus
  // must not hide either range from the check.
  assert.equal(parseCompText('$80,000 + $5,000 signing bonus - $90,000 per year; $5,000 + $1,000 signing bonus - $6,000 per month'), null);
});

test('a hyphen before the cue still counts', () => {
  assert.deepEqual(flat('Gehalt-ab 50.000 €'), [50000, null, 'EUR', false, true]);
  assert.deepEqual(flat('Gehalt-bis zu 60.000 €'), [null, 60000, 'EUR', true, false]);
});

test('a removed schedule does not hide the figure from the pay period', () => {
  // "$1,000 40 hours per week a week": the schedule's sentinel must not stop
  // "a week" from naming the pay period, so the figure stays weekly (52k/yr).
  const p = parseCompText('$1,000 40 hours per week a week');
  assert.deepEqual([p.min, p.max, p.period], [52000, 52000, 'year']);
});

test('a removed schedule does not hide "pcm" from the period', () => {
  // "£2,500 40 hours per week pcm": the schedule's sentinel must not stop the
  // trailing "pcm" from naming monthly pay, so the figure is 2,500 x 12 = 30,000.
  const p = parseCompText('£2,500 40 hours per week pcm');
  assert.deepEqual([p.min, p.max, p.currency, p.statedPeriod], [30000, 30000, 'GBP', 'month']);
});

test('a period word between the cue and the figure breaks the cue', () => {
  // "ab monthly 5.000 €": "monthly" stands between "ab" and the figure, so
  // "ab" is not a floor cue here; the same word still names the period.
  assert.deepEqual(flat('ab monthly 5.000 €'), [60000, 60000, 'EUR', false, false]);
  // Without a word in between the cue still reads.
  assert.deepEqual(flat('ab 5.000 € monatlich'), [60000, null, 'EUR', false, true]);
});

test('a removed schedule does not shift the pcm check', () => {
  // The sentinel-free view keeps a stripped span's width so the offset of a
  // later "pcm" is still the one in the original text.
  assert.deepEqual(flat('£2,000 40 hours per week pcm - £2,500 pcm'), [24000, 30000, 'GBP', false, false]);
});

test('a currency code between a localized cue and the figure is a designation', () => {
  assert.deepEqual(flat('ab EUR 50.000'), [50000, null, 'EUR', false, true]);
  assert.deepEqual(flat('bis zu USD 60.000'), [null, 60000, 'USD', true, false]);
  assert.deepEqual(flat('EUR 60.000'), [60000, 60000, 'EUR', false, false]);
});
