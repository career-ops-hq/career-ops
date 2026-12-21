// tests/reply-matcher-from-header-linear.test.mjs
// parseFromHeader reads a From header the sender wrote, so a malformed one must
// cost linear time. Before, the name and address patterns retried every split
// of a long run of spaces or dots: 50,000 of them took several seconds.
//
// Run:  node --test tests/reply-matcher-from-header-linear.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseFromHeader } from '../reply-matcher.mjs';

// Ten times the input may take ten times as long, not a hundred. A slow runner
// alone does not fail it: the large run must also take over a second.
function assertLinear(label, build, small = 5000, large = 50000) {
  const time = (n) => {
    const header = build(n);
    const started = performance.now();
    parseFromHeader(header);
    return performance.now() - started;
  };
  const smallRun = Math.max(time(small), 1);
  const largeRun = time(large);
  assert.ok(largeRun < 1000 || largeRun / smallRun < 40,
    `${label} scaled superlinearly: ${Math.round(smallRun)} ms for ${small}, ${Math.round(largeRun)} ms for ${large}`);
}

test('a malformed From header is parsed in linear time', () => {
  assertLinear('spaces inside a name', (n) => `x${' '.repeat(n)}x`);
  assertLinear('spaces before the address', (n) => `"Jane${' '.repeat(n)}x<a@b.co>`);
  assertLinear('an open quote, then spaces', (n) => `"${' '.repeat(n)}x<`);
  assertLinear('dots in a bare address', (n) => `a@${'.'.repeat(n)}@`);
  assertLinear('dots in a bracketed address', (n) => `Jane <a@${'.'.repeat(n)}@>`);
});

test('the header shapes around those runs still parse the same', () => {
  for (const [header, name, email] of [
    ['  "Jane Doe"  < jane@acme.com >  ', 'Jane Doe', 'jane@acme.com'],
    ['<jane@acme.com>', '', 'jane@acme.com'],
    ['"" <jane@acme.com>', '', 'jane@acme.com'],
    ['"Jane Doe <jane@acme.com>', 'Jane Doe', 'jane@acme.com'],
    ['Jane Doe" <jane@acme.com>', 'Jane Doe', 'jane@acme.com'],
    ['Jane "JD" Doe <jane@acme.com>', 'Jane "JD" Doe <jane@acme.com>', null],
    ['Jane Doe <jane@mail.acme.co.uk>', 'Jane Doe', 'jane@mail.acme.co.uk'],
    ['Jane Doe <jane@acme>', 'Jane Doe', null],
    ['Jane Doe <jane@acme.>', 'Jane Doe', null],
    ['Jane Doe <jane@.com>', 'Jane Doe', null],
    ['jane@acme..com', '', 'jane@acme..com'],
    ['jane@.acme.com', '', 'jane@.acme.com'],
    ['jane@acme.', 'jane@acme.', null],
  ]) {
    assert.deepEqual(parseFromHeader(header), { name, email }, JSON.stringify(header));
  }
});
