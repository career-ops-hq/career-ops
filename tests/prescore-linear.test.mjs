// tests/prescore-linear.test.mjs
// extractJdComp reads the whole posting, so a figure followed by a long run of
// blanks (a padded table, a pasted PDF) must cost linear time. Before, the
// trailing-currency, "between ... and" and lakh-range patterns retried every
// split of the run: a "1" and 4,000 spaces took about 24 seconds.
//
// Run:  node --test tests/prescore-linear.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { extractJdComp } from '../prescore.mjs';

// Ten times the input may take ten times as long, not a hundred. A slow runner
// alone does not fail it: the large run must also take over a second.
function assertLinear(label, build, small = 250, large = 2500) {
  const time = (n) => {
    const text = build(n);
    const started = performance.now();
    extractJdComp(text);
    return performance.now() - started;
  };
  const smallRun = Math.max(time(small), 1);
  const largeRun = time(large);
  assert.ok(largeRun < 1000 || largeRun / smallRun < 40,
    `${label} scaled superlinearly: ${Math.round(smallRun)} ms for ${small}, ${Math.round(largeRun)} ms for ${large}`);
}

test('a figure followed by a long run of blanks is read in linear time', () => {
  assertLinear('blanks after a figure', (n) => `1${' '.repeat(n)}x`);
  assertLinear('tabs after a figure', (n) => `1${'\t'.repeat(n)}x`);
  assertLinear('blanks after a currency figure', (n) => `£1${' '.repeat(n)}`);
  assertLinear('blanks after a "between" figure', (n) => `between 1${' '.repeat(n)}x`);
});

test('the bands around those blank runs still read the same', () => {
  const bands = (text) => extractJdComp(text).annual.map((f) => [f.min, f.max, f.currency]);
  assert.deepEqual(bands('80.000 - 100.000 EUR'), [[80000, 100000, 'EUR']]);
  assert.deepEqual(bands('75 000 EUR et 90 000 EUR'), [[75000, 90000, 'EUR']]);
  assert.deepEqual(bands('80 k EUR'), [[80000, 80000, 'EUR']]);
  assert.deepEqual(bands('between 90,000   and 120,000 USD'), [[90000, 120000, 'USD']]);
  assert.deepEqual(bands('₹12 lpa  -  18 lpa'), [[1200000, 1800000, 'INR']]);
});
