// A scheduled sweep whose vendor lists leave no source is refused at save time:
// scan-ats-full.mjs rejects that command, so every scheduled run would fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// Only a checkout with no web/ skips; a web/ with no sources must fail.
const skip = existsSync(join(ROOT, 'web')) ? false : 'web/ is not installed';
const { cleanFullScan, SWEEP_VENDORS } = skip ? {} : await import('../web/src/lib/scheduled-full-scan.mjs');

test('a vendor selection that leaves no source is rejected', { skip }, () => {
  assert.throws(() => cleanFullScan({ vendors: ['lever'], skipVendors: ['lever'] }), /No vendor left to scan/);
  assert.throws(() => cleanFullScan({ skipVendors: [...SWEEP_VENDORS] }), /No vendor left to scan/);
});

test('a selection with one source left is kept', { skip }, () => {
  assert.deepEqual(cleanFullScan({ vendors: ['lever', 'ashby'], skipVendors: ['lever'] }).vendors, ['lever', 'ashby']);
  assert.deepEqual(cleanFullScan({ skipVendors: SWEEP_VENDORS.slice(1) }).skipVendors, SWEEP_VENDORS.slice(1));
});
