// tests/relative-age-polish-seconds.test.mjs — Polish "sekundę temu" is "a second ago".
//
// relative-age.mjs lists Polish as a read language and carries Polish singular
// units before "temu", but the seconds entry is missing: the bare word before
// "temu" matches none of POLISH_SINGULAR_UNITS, so "sekundę temu" gave no age
// while the other units ("minutę temu", "godzinę temu", ...) worked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { relativeAgeMs } from '../lib/relative-age.mjs';

test('Polish reads a bare singular second before temu', () => {
  assert.equal(relativeAgeMs('sekundę temu'), 1000);
  assert.equal(relativeAgeMs('sekunda temu'), 1000);
  assert.equal(relativeAgeMs('Opublikowano sekundę temu'), 1000);
  // Without "temu" the word is not an age, and a count still wins.
  assert.equal(relativeAgeMs('sekundę'), undefined);
  assert.equal(relativeAgeMs('2 sekundy temu'), 2000);
});
