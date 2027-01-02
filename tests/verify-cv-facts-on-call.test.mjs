import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditClaims, diagnoseCoverage, metricClaims, sourceMetricClaims } from '../verify-cv-facts.mjs';

test('24/7 on-call coverage neither claims nor supports seven incidents', () => {
  const coverage = 'I shared 24/7 on-call responsibility for production incidents.';
  assert.deepEqual(auditClaims(coverage, 'Provided round-the-clock support.').invented, []);
  assert.deepEqual(auditClaims('Handled 7 incidents.', coverage).invented, ['7 incidents']);
  for (const term of ['on‑call', 'on–call']) {
    assert.deepEqual([...metricClaims(`I was ${term} 24/7 for production incidents.`)], []);
    assert.deepEqual([...sourceMetricClaims(`24/7 ${term}`)], []);
  }
});

test('coverage leaves explicit metrics intact', () => {
  const text = 'Provided 24/7 customer support and handled 7 production incidents.';
  assert.deepEqual([...metricClaims(text)], ['7 incidents']);
  assert.deepEqual([...metricClaims('Maintained 24/7 monitoring with 99.9% uptime.')], ['99.9%']);
  assert.deepEqual([...metricClaims('Paid $24/7 support seats.')], ['$24']);
  assert.deepEqual([...metricClaims('Paid USD  24/7 support seats.')], ['$24']);
  assert.deepEqual([...metricClaims('Paid USD\n24/7 support seats.')], ['$24']);
  const amount = 'Paid EUR 25,24/7 on–call seats.';
  assert.equal(auditClaims(amount, 'Paid EUR 25').invented.length, 1);
  assert.deepEqual(auditClaims(amount, 'Paid EUR 25,24').invented, []);
  assert.deepEqual(auditClaims('Maintained %25,24/7 monitoring.', 'Maintained %25 monitoring.').invented, ['25.24%']);
  assert.deepEqual([...sourceMetricClaims('Support,24/7 on-call')], []);
  assert.deepEqual([...metricClaims('Provided support 24/7 for customers.')], []);
});

test('repeated availability does not trigger a count coverage warning', () => {
  assert.equal(diagnoseCoverage('Provided 24/7 operational support. Provided 24/7 monitoring.'), null);
});
