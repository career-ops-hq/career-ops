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
  // Plain letters are a name, not a dotted legal form.
  ['Team A B', ['Team Inc'], null],
  ['Team A B', ['Team A B'], 'Team A B'],
  ['Team', ['Team AB'], 'Team AB'],
  // Legal forms are removed until none is left.
  ['Acme Inc B.V.', ['Acme'], 'Acme'],
  ['Acme', ['Acme Inc B.V.'], 'Acme Inc B.V.'],
  ['Acme Co., Ltd.', ['Acme'], 'Acme'],
  ['Acme Holdings Ltd', ['Acme Holdings'], 'Acme Holdings'],
  // The company itself is never consumed by its legal form.
  ['X B.V.', ['X'], 'X'],
  ['X', ['X B.V.'], 'X B.V.'],
  ['X B.V.', ['Y B.V.'], null],
  ['Acme S. A.', ['Acme'], 'Acme'],
  ['Acme P.L.C.', ['Acme Ltd'], 'Acme Ltd'],
  // Punctuation-separated and stacked dotted suffixes (CodeRabbit on #8367).
  ['Acme', ['Acme-Inc'], 'Acme-Inc'],
  ['Acme-GmbH', ['Acme Inc'], 'Acme Inc'],
  ['Acme', ['Acme/Inc'], 'Acme/Inc'],
  ['Acme', ['Acme (B.V.)'], 'Acme (B.V.)'],
  ['Acme', ['Acme B.V.;'], 'Acme B.V.;'],
  ['Acme', ['Acme Inc .'], 'Acme Inc .'],
  ['Acme', ['Acme A/S'], 'Acme A/S'],
  ['Acme', ['Acme S. A. B. V.'], 'Acme S. A. B. V.'],
  ['Acme Inc', ['Acme S. A. B. V.'], 'Acme S. A. B. V.'],
  ['J. P.', ['J. P. B. V.'], 'J. P. B. V.'],
  ['Company U.', ['Company U. S. A.'], null],
  ['Blue Spa LLC', ['Blue Inc'], null],
  ['Blue Inc', ['Blue Spa LLC'], null],
  ['Blue Spa LLC', ['Blue Spa'], 'Blue Spa'],
  ['Blue Spa', ['Blue Spa LLC'], 'Blue Spa LLC'],
  ['Blue Spa Corp', ['Blue Spa LLC'], 'Blue Spa LLC'],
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
