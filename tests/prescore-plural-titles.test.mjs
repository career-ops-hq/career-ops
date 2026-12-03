import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreDomain } from '../prescore.mjs';

for (const title of ['Truck Drivers', 'Cashiers', 'Staff Accountants', 'Delivery Drivers', 'Line Cooks']) {
  test('plural non-software title is classified: ' + title, () => {
    assert.equal(scoreDomain(title).score, 1);
  });
}

test('plural title with a tech noun is still software', () => {
  assert.equal(scoreDomain('Nurse Scheduling Platform Engineers').score, 5);
});
