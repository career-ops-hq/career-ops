// tests/relative-age-polish-bare-units.test.mjs — Polish writes "a week ago" as
// a bare singular unit before "temu" (#9548).
//
// relative-age.mjs lists Polish as a read language and its unit lists hold the
// Polish unit words, but the parser only reads a unit after a digit or an
// article, and Polish has no article. "tydzień temu" gave no age while the digit
// form "1 tydzień temu" worked. Only the singular stands for one: the plural and
// genitive forms follow a count this module does not read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { relativeAgeMs } from '../lib/relative-age.mjs';

const H = 3600e3, D = 24 * H;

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

test('a Polish count the module cannot read stays unread, not one unit', () => {
  // The plural and genitive forms follow a count: "kilka dni temu" is "a few
  // days ago", "pół roku temu" half a year, and 1,000 godzin is a count
  // COUNT_RE rejects on purpose. Only the singular stands for one.
  assert.equal(relativeAgeMs('kilka dni temu'), undefined);
  assert.equal(relativeAgeMs('dwa tygodnie temu'), undefined);
  assert.equal(relativeAgeMs('pół roku temu'), undefined);
  assert.equal(relativeAgeMs('1,000 godzin temu'), undefined);
  assert.equal(relativeAgeMs('3 miesiące temu'), 3 * 30 * D);
});
