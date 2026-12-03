import test from 'node:test';
import assert from 'node:assert/strict';
import { prescore, scoreDomain } from '../prescore.mjs';

for (const title of ['Truck Drivers', 'Cashiers', 'Staff Accountants', 'Delivery Drivers', 'Line Cooks']) {
  test('plural non-software title is classified: ' + title, () => {
    assert.equal(scoreDomain(title).score, 1);
  });
}

test('plural title with a tech noun is still software', () => {
  assert.equal(scoreDomain('Nurse Scheduling Platform Engineers').score, 5);
});

// A heading that IS the plural occupation is the confident title: its domain
// and title signals score (1 for a non-software role) instead of reading
// unknown (4) because the singular-only vocabulary missed it.
const CASHIERS_JD = '# Cashiers\n\nWe are hiring cashiers for the night shift.\n\n## Requirements\n- Till work\n- Register\n';

test('a plural occupation heading scores domain and title instead of unknown', () => {
  const result = prescore({ jdText: CASHIERS_JD, cvText: 'JavaScript', profile: { target_roles: { primary: ['Backend Engineer'] } } });
  assert.equal(result.signals.domain.score, 1);
  assert.equal(result.signals.title.score, 1);
});

test('the singular heading scores the same way', () => {
  const result = prescore({ jdText: CASHIERS_JD.replace('Cashiers', 'Cashier').replace('cashiers', 'a cashier'), cvText: 'JavaScript', profile: { target_roles: { primary: ['Backend Engineer'] } } });
  assert.equal(result.signals.domain.score, 1);
  assert.equal(result.signals.title.score, 1);
});
