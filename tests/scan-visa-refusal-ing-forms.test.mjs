import test from 'node:test';
import assert from 'node:assert/strict';
import { buildVisaFilter } from '../scan.mjs';

test('visa refusal wording with -ing and "not currently" is dropped in both modes', () => {
  const normal = buildVisaFilter({ enabled: true });
  const strict = buildVisaFilter({ enabled: true, require_mention: true });
  for (const text of [
    'We are not currently providing visa sponsorship for this position.',
    'We are not offering visa sponsorship at this time.',
    'We do not currently offer visa sponsorship.',
    'Visa sponsorship is not currently available.',
    'Visa sponsorship is unavailable for this role.',
    'We are unable to provide visa sponsorship.',
  ]) {
    assert.equal(normal(text), false, text);
    assert.equal(strict(text), false, text);
  }
});

test('a posting that offers sponsorship is still kept', () => {
  const normal = buildVisaFilter({ enabled: true });
  const strict = buildVisaFilter({ enabled: true, require_mention: true });
  assert.equal(normal('We are offering visa sponsorship for this role.'), true);
  assert.equal(strict('We are offering visa sponsorship for this role.'), true);
});
