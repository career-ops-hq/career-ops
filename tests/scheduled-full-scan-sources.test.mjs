// A scheduled sweep whose vendor lists leave no source is refused at save time:
// scan-ats-full.mjs rejects that command, so every scheduled run would fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanFullScan, SWEEP_VENDORS } from '../web/src/lib/scheduled-full-scan.mjs';

test('a vendor selection that leaves no source is rejected', () => {
  assert.throws(() => cleanFullScan({ vendors: ['lever'], skipVendors: ['lever'] }), /No vendor left to scan/);
  assert.throws(() => cleanFullScan({ skipVendors: [...SWEEP_VENDORS] }), /No vendor left to scan/);
});

test('a selection with one source left is kept', () => {
  assert.deepEqual(cleanFullScan({ vendors: ['lever', 'ashby'], skipVendors: ['lever'] }).vendors, ['lever', 'ashby']);
  assert.deepEqual(cleanFullScan({ skipVendors: SWEEP_VENDORS.slice(1) }).skipVendors, SWEEP_VENDORS.slice(1));
});
