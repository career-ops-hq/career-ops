import test from 'node:test';
import assert from 'node:assert/strict';
import { matchPriorityOverride, prescore } from '../prescore.mjs';

for (const [company, entries, expected] of [
  ['Acme', ['Acme Inc'], 'Acme Inc'],
  ['Acme GmbH', ['Acme'], 'Acme'],
  ['Acme Corp', ['Acme Corporation'], 'Acme Corporation'],
  ['Acme, Inc.', ['Acme LLC'], 'Acme LLC'],
  ['Acme', ['Acme Labs'], null],
  ['Acme', ['Acme B.V.'], 'Acme B.V.'],
  ['Acme B.V.', ['Acme'], 'Acme'],
  ['Acme Labs', ['Acme Inc'], null],
  ['Acme Labs', ['Acme B.V.'], null],
  ['Metal', ['Meta Inc'], null],
  ['Co', ['Inc'], null],
]) {
  test(`priority match "${company}" vs ${JSON.stringify(entries)}`, () => {
    assert.equal(matchPriorityOverride(company, entries), expected);
  });
}

test('a priority company listed with its legal form still bypasses the gate', () => {
  const profile = { target_roles: { primary: ['Backend Engineer'] }, pipeline: { prescore: { enabled: true } } };
  const jd = 'Title: Registered Nurse\nCompany: Acme\n## Requirements\n- Rust\n- Go\n- Haskell\n';
  const result = prescore({ jdText: jd, cvText: 'Python', profile, priorityCompanies: ['Acme Inc'] });
  assert.equal(result.verdict, 'proceed');
  assert.equal(result.override, 'priority-list');
});
