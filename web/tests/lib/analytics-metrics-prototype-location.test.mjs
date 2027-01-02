// canonicalizeLocation() looked a city alias up on a plain object
// without an own-property check, so "constructor" returned the Object
// constructor instead of the title-cased city. Prototype-shaped city
// names must stay plain strings; known aliases still map.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalizeLocation } from '../../src/lib/analytics-metrics.mjs';

test('a prototype-named city stays a plain title-cased string', () => {
  assert.equal(canonicalizeLocation('constructor'), 'Constructor');
  assert.equal(canonicalizeLocation('constructor, India'), 'Constructor, India');
});

test('known city aliases still map', () => {
  assert.equal(canonicalizeLocation('singapore, on-site'), 'Singapore');
  assert.equal(canonicalizeLocation('munich, Germany'), 'Munich');
});
