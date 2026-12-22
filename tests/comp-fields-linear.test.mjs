// tests/comp-fields-linear.test.mjs
// The pay parser must read a long run of blanks, digits or grouped figures in linear time:
// compFromReport scans every line of a report's archived posting, and an ATS salary cell
// comes from the provider, so neither length is ours to choose.
//
// Run:  node --test tests/comp-fields-linear.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { compFromAts, compFromReport, normalizeEuropeanAmounts, parseCompText } from '../lib/comp-fields.mjs';

// Ten times the input may take ten times as long, not a hundred. A slow runner alone does
// not fail it: the large run must also take over a second.
function assertLinear(label, run, build, small = 4000, large = 40000) {
  const time = (n) => {
    const text = build(n);
    const started = performance.now();
    run(text);
    return performance.now() - started;
  };
  const smallRun = Math.max(time(small), 1);
  const largeRun = time(large);
  assert.ok(largeRun < 1000 || largeRun / smallRun < 40,
    `${label} scaled superlinearly: ${Math.round(smallRun)} ms for ${small}, ${Math.round(largeRun)} ms for ${large}`);
}

test('a long run of blanks after a figure is parsed in linear time', () => {
  assertLinear('blanks', parseCompText, (n) => `$5,000${' '.repeat(n)}x`);
  assertLinear('tabs and blanks', parseCompText, (n) => `$5,000${' \t'.repeat(n / 2)}x`);
});

test('a long run of space groups is parsed in linear time', () => {
  // CodeRabbit on #8815: the trailing-sign group patterns started a match at
  // every group of the run and consumed the rest of it before failing.
  assertLinear('space groups', parseCompText, (n) => `${'100 '.repeat(n / 4)}nothing`, 4000, 60000);
  assertLinear('space groups before a code', parseCompText, (n) => `${'100 '.repeat(n / 4)}EUR`, 4000, 60000);
});

test('a long run of digits or comma groups is parsed in linear time', () => {
  assertLinear('digits', compFromAts, (n) => `$${'1'.repeat(n)} x`);
  assertLinear('comma groups', compFromAts, (n) => `$1${',1'.repeat(n / 2)}`);
  assertLinear('digits before a euro word', compFromAts, (n) => `${'1'.repeat(n)} euro`);
});

test('European grouping is normalised in linear time', () => {
  assertLinear('dot groups', normalizeEuropeanAmounts, (n) => `€1${'.000'.repeat(n / 4)}`);
  assertLinear('many figures', normalizeEuropeanAmounts, (n) => 'Gehalt 1.000 € pro Monat. '.repeat(n / 26), 4000, 40000);
});

test('a report line with a long digit run is scanned in linear time', () => {
  const report = (n) => `# Acme - Engineer\n\n## Job Description (archived verbatim)\n\nSalary $120,000 - $150,000 per year.\nRef ${'7'.repeat(n)}\n`;
  assertLinear('report digits', compFromReport, report);
});

test('figures around the runs read as before', () => {
  const pay = (text) => {
    const r = parseCompText(text);
    return r && [r.min, r.max, r.period];
  };
  assert.deepEqual(pay('$5,000 - $6,000          per month'), [60000, 72000, 'year']);
  assert.deepEqual(pay('$1,234,567'), [1234567, 1234567, 'year']);
  assert.deepEqual(pay('40k,50k-60k'), [50000, 60000, 'year']);
  assert.equal(normalizeEuropeanAmounts('€1.000.000 und 2.500,50 €'), '€1000000 und €2500.50');
  assert.equal(normalizeEuropeanAmounts("CHF 120'000 - 150'000"), 'CHF 120000 - 150000');
  assert.equal(compFromReport('# Acme - Engineer\n\nThe posted salary is $120,000 - $150,000 per year.\n').status, 'parsed');
});

test('a sign after a long run of space-grouped figures is found in linear time', () => {
  // CodeRabbit on #8815: the sign rule retried every suffix of the run, so this
  // input took 616 ms at 32k characters and 2.3 s at 64k.
  assertLinear('grouped figures', normalizeEuropeanAmounts, (n) => `€120000; ${'100 '.repeat(n / 4)}nothing`, 6400, 64000);
});
