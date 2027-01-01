import test from 'node:test';
import assert from 'node:assert/strict';
import { regionIdFor, normalizeSearchEntry, resolveTopdevSearches } from '../scan-topdev.mjs';

// REGION_IDS is a plain frozen object: a bare lookup for `constructor` or
// `__proto__` returns an Object.prototype member, so normalizeSearchEntry took
// it for a valid region id and the bad location failed later as a fatal
// invalid-region error instead of being rejected as an unknown location.
test('regionIdFor ignores inherited Object.prototype keys', () => {
  assert.strictEqual(regionIdFor('constructor'), null);
  assert.strictEqual(regionIdFor('__proto__'), null);
});

test('normalizeSearchEntry rejects an inherited-key location as unknown', () => {
  assert.throws(
    () => normalizeSearchEntry({ keyword: 'backend', location: 'constructor' }, 1),
    /topdev_searches\[1\]: unknown location "constructor"/,
  );
  assert.throws(
    () => resolveTopdevSearches({ topdev_searches: [{ keyword: 'backend', location: '__proto__' }] }, null),
    /unknown location "__proto__"/,
  );
});
