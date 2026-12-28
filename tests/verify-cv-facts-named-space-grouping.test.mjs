// Named HTML spaces must reach digit grouping before markup is removed.
// Splitting the source amount can both reject a truthful CV and back a
// smaller invented amount. Decode once, without joining adjacent HTML cells.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditClaims, metricClaims, stripMarkup } from '../verify-cv-facts.mjs';

const claims = text => [...metricClaims(text)];

for (const [name, separator] of [['nbsp', '&nbsp;'], ['thinsp', '&thinsp;']]) {
  const grouped = `900${separator}000`;
  const cases = [
    ['ISO prefix', `PLN ${grouped}`, 'pln900000'],
    ['ISO suffix', `${grouped} PLN`, 'pln900000'],
    ['euro symbol', `€${grouped}`, '€900000'],
    ['dollar symbol', `$${grouped}`, '$900000'],
    ['count', `${grouped} users`, '900000 users'],
    ['multiple groups', `${grouped}${separator}000 users`, '900000000 users'],
  ];
  for (const [kind, text, expected] of cases) {
    test(`${name}: ${kind} reads the entire figure`, () => {
      assert.deepEqual(claims(text), [expected]);
    });
  }

  for (const [kind, encoded, plain, smaller, smallerKey] of [
    ['ISO prefix', `PLN ${grouped}`, 'PLN 900 000', 'PLN 900', 'pln900'],
    ['ISO suffix', `${grouped} PLN`, '900 000 PLN', '000 PLN', 'pln000'],
    ['symbol', `€${grouped}`, '€900 000', '€900', '€900'],
    ['count', `${grouped} users`, '900 000 users', '000 users', '000 users'],
  ]) {
    test(`${name}: truthful ${kind} matches in both directions; truncated claim is blocked`, () => {
      assert.deepEqual(auditClaims(plain, encoded).invented, []);
      assert.deepEqual(auditClaims(encoded, plain).invented, []);
      assert.deepEqual(auditClaims(smaller, encoded).invented, [smallerKey]);
    });
  }
}

test('literal spaces and numeric HTML space entities retain their existing behavior', () => {
  for (const separator of [' ', '\u00a0', '\u2009', '\u202f', '&#160;', '&#xA0;', '&#8239;', '&#8201;']) {
    assert.deepEqual(claims(`PLN 900${separator}000`), ['pln900000']);
    assert.deepEqual(claims(`900${separator}000 users`), ['900000 users']);
  }
});

test('named spaces outside digit grouping remain whitespace', () => {
  assert.equal(stripMarkup('A&nbsp;B&thinsp;C'), 'A B C');
  assert.equal(stripMarkup('2026&nbsp;100 users'), '2026 100 users');
  assert.equal(stripMarkup('12&nbsp;50'), '12 50');
});

test('adjacent table cells must not become a newly joined figure', () => {
  assert.equal(stripMarkup('<td>12</td><td>500</td>'), '12 500');
  assert.deepEqual(claims('<td>12</td><td>500 users</td>'), ['500 users']);
  assert.deepEqual(auditClaims('12500 users', '<td>12</td><td>500 users</td>').invented, ['12500 users']);
});

test('escaped entities and escaped markup are still decoded only once', () => {
  assert.equal(stripMarkup('900&amp;nbsp;000 users'), '900&nbsp;000 users');
  assert.equal(stripMarkup('&lt;td&gt;12&lt;/td&gt;'), '<td>12</td>');
});
