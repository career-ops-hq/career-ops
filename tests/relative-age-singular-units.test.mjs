import test from 'node:test';
import assert from 'node:assert/strict';
import { relativeAgeMs } from '../lib/relative-age.mjs';
import { parsePostedAt as viterbit } from '../providers/viterbit.mjs';

const H = 3600e3, D = 24 * H;

test('German reads one day and one year, whose singular has no -e', () => {
  assert.equal(relativeAgeMs('vor 1 Tag'), D);
  assert.equal(relativeAgeMs('vor einem Tag'), D);
  assert.equal(relativeAgeMs('vor 1 Jahr'), 365 * D);
  assert.equal(relativeAgeMs('vor einem Jahr'), 365 * D);
  // The plural and dative plural still read.
  assert.equal(relativeAgeMs('vor 2 Tagen'), 2 * D);
  assert.equal(relativeAgeMs('10 Tage'), 10 * D);
  assert.equal(relativeAgeMs('vor 3 Jahren'), 3 * 365 * D);
});

test('French reads the feminine article une as one', () => {
  assert.equal(relativeAgeMs('il y a une minute'), 60e3);
  assert.equal(relativeAgeMs('il y a une heure'), H);
  assert.equal(relativeAgeMs('Publié il y a une semaine'), 7 * D);
  // Like every article, it is one only next to a past marker.
  assert.equal(relativeAgeMs('une semaine de congés'), undefined);
});

test('Polish reads the accusative hour that follows one', () => {
  assert.equal(relativeAgeMs('1 godzinę temu'), H);
  assert.equal(relativeAgeMs('2 godziny temu'), 2 * H);
  assert.equal(relativeAgeMs('5 godzin temu'), 5 * H);
});

test('Polish reads a unit with no count before it, next to temu', () => {
  // Polish has no article: the singular unit stands alone. Keyed to "temu", so
  // a unit word away from it is not an age (#9548).
  assert.equal(relativeAgeMs('tydzień temu'), 7 * D);
  assert.equal(relativeAgeMs('miesiąc temu'), 30 * D);
  assert.equal(relativeAgeMs('rok temu'), 365 * D);
  assert.equal(relativeAgeMs('godzinę temu'), H);
  assert.equal(relativeAgeMs('minutę temu'), 60e3);
  assert.equal(relativeAgeMs('dzień temu'), D);
  assert.equal(relativeAgeMs('Opublikowano miesiąc temu'), 30 * D);
  assert.equal(relativeAgeMs('Dodano tydzień temu'), 7 * D);
  // Without the past marker nothing changes, and a count still wins.
  assert.equal(relativeAgeMs('tydzień urlopu'), undefined);
  assert.equal(relativeAgeMs('1 tydzień temu'), 7 * D);
});

test('a provider dates a card posted one day or one week ago', () => {
  const now = Date.UTC(2026, 5, 15, 12);
  assert.equal(viterbit('vor 1 Tag', now), Date.UTC(2026, 5, 14));
  assert.equal(viterbit('il y a une semaine', now), Date.UTC(2026, 5, 8));
});
