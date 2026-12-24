// parseCompText reads a cap or a floor that a posting writes in its own
// language. "bis zu 60.000 €" is a ceiling, not a fixed 60,000: stored as
// min = max = 60,000 it clears a candidate's 55,000 floor that the posting may
// never pay. "up to" and "from" already worked; their German, French, Spanish,
// Italian, Portuguese and Dutch counterparts did not.
// Run: node --test tests/comp-fields-local-caps-floors.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText } from '../lib/comp-fields.mjs';

const read = (text) => {
  const p = parseCompText(text);
  return p && { min: p.min, max: p.max, upTo: p.upTo, floorOnly: p.floorOnly };
};
const exact = (n) => ({ min: n, max: n, upTo: false, floorOnly: false });

test('a cap in another language is a ceiling only', () => {
  const ceiling = (max) => ({ min: null, max, upTo: true, floorOnly: false });
  assert.deepEqual(read('bis zu 60.000 €'), ceiling(60000));
  assert.deepEqual(read('Gehalt: bis zu 60.000 € brutto jährlich'), ceiling(60000));
  assert.deepEqual(read("jusqu'à 55 k€"), ceiling(55000));
  assert.deepEqual(read('jusqu’à 55k€ brut annuel'), ceiling(55000));
  assert.deepEqual(read('hasta 50.000 € al año'), ceiling(50000));
  assert.deepEqual(read('fino a 50.000 €'), ceiling(50000));
  assert.deepEqual(read('até R$ 10.000 por mês'), ceiling(120000));
  assert.deepEqual(read('bis zu EUR 60.000'), ceiling(60000));
});

test('a floor in another language is a floor only', () => {
  const floor = (min) => ({ min, max: null, upTo: false, floorOnly: true });
  assert.deepEqual(read('à partir de 45 k€'), floor(45000));
  assert.deepEqual(read('ab 50.000 € brutto jährlich'), floor(50000));
  assert.deepEqual(read('a partir de 40.000 €'), floor(40000));
  assert.deepEqual(read('desde 40.000 €'), floor(40000));
  assert.deepEqual(read('a partire da 40.000 €'), floor(40000));
  assert.deepEqual(read('vanaf € 4.000 per maand'), floor(48000));
});

test('the same words about something else leave the figure exact', () => {
  // "ab sofort" is "starting now", "desde casa" "from home", "bis zu 30 Tage"
  // a holiday allowance: none of them stands before the pay figure.
  assert.deepEqual(read('Vollzeit ab sofort, 60.000 €'), exact(60000));
  assert.deepEqual(read('bis zu 30 Tage Urlaub, 60.000 €'), exact(60000));
  assert.deepEqual(read('Teletrabajo desde casa, 40.000 €'), exact(40000));
  assert.deepEqual(read('Candidatures jusqu’à fin janvier, 45 k€'), exact(45000));
  assert.deepEqual(read('hasta el 31 de enero, 45.000 €'), exact(45000));
});

test('English caps, floors and exact figures read as before', () => {
  assert.deepEqual(read('up to €60k'), { min: null, max: 60000, upTo: true, floorOnly: false });
  assert.deepEqual(read('from €50k'), { min: 50000, max: null, upTo: false, floorOnly: true });
  assert.deepEqual(read('€55k'), { min: 55000, max: 55000, upTo: false, floorOnly: false });
});

test('a cap or floor word before a removed schedule or bonus stays with it', () => {
  // The schedule and the bonus are taken out before the figures are read. The
  // words in front of them belong to them, not to the salary after the gap.
  assert.deepEqual(read('bis zu 40 Stunden/Woche\n60.000 €'), exact(60000));
  assert.deepEqual(read('ab 5.000 € Antrittsprämie\n60.000 €'), exact(60000));
  assert.deepEqual(read('jusqu’à 35 heures par semaine, 45 k€'), exact(45000));
  // Right before the salary they still cap or floor it.
  assert.deepEqual(read('40 Stunden/Woche, bis zu 60.000 €'), { min: null, max: 60000, upTo: true, floorOnly: false });
  assert.deepEqual(read('5.000 € Antrittsprämie, ab 60.000 €'), { min: 60000, max: null, upTo: false, floorOnly: true });
});

test('a currency word between the cap or floor and the figure is part of the amount', () => {
  const ceiling = { min: null, max: 60000, upTo: true, floorOnly: false };
  const floor = { min: 50000, max: null, upTo: false, floorOnly: true };
  assert.deepEqual(read('bis zu Euro 60.000'), ceiling);
  assert.deepEqual(read('hasta euros 60.000'), ceiling);
  assert.deepEqual(read('ab Euro 50.000'), floor);
  assert.deepEqual(read('ab euros 50.000 brutto'), floor);
  // The word does not carry a cap or a floor across a removed schedule.
  assert.deepEqual(read('bis zu 40 Stunden/Woche Euro 60.000'), exact(60000));
  assert.deepEqual(read('ab sofort, Euro 60.000'), exact(60000));
});

test('the end of a longer word is not a cap or floor, however far the figure is', () => {
  assert.deepEqual(read(`Grab${' '.repeat(22)}€60.000`), exact(60000));
  assert.deepEqual(read('Grab €60.000'), exact(60000));
});

const ceiling = (max) => ({ min: null, max, upTo: true, floorOnly: false });
const floor = (min) => ({ min, max: null, upTo: false, floorOnly: true });

test('höchstens is a cap', () => {
  assert.deepEqual(read('höchstens 60.000 €'), ceiling(60000));
});

test('maximaal is a cap', () => {
  assert.deepEqual(read('maximaal 60.000 €'), ceiling(60000));
});

test('tot is a cap', () => {
  assert.deepEqual(read('tot € 5.000 per maand'), ceiling(60000));
});

test('tot maximaal is a cap', () => {
  assert.deepEqual(read('tot maximaal 60.000 €'), ceiling(60000));
});

test('máximo is a cap', () => {
  assert.deepEqual(read('máximo 60.000 €'), ceiling(60000));
});

test('massimo is a cap', () => {
  assert.deepEqual(read('massimo 50.000 €'), ceiling(50000));
});

test('au mieux is a cap', () => {
  assert.deepEqual(read('au mieux 60.000 €'), ceiling(60000));
});

test('mindestens is a floor', () => {
  assert.deepEqual(read('mindestens 50.000 €'), floor(50000));
});

test('dès is a floor', () => {
  assert.deepEqual(read('dès 45.000 €'), floor(45000));
});

test('ten minste is a floor', () => {
  assert.deepEqual(read('ten minste 40.000 €'), floor(40000));
});
