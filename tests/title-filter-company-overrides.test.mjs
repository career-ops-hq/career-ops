// tests/title-filter-company-overrides.test.mjs — title_filter_overrides adds
// positive keywords for the companies it lists and changes nothing for the rest.
// Accent and spacing rules: tests/title-filter-override-fold.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildTitleFilterOverrides, buildTitleFilterWithOverrides } from '../scan.mjs';

const TITLE_FILTER = { positive: ['instructional designer', 'edtech'], negative: ['intern'] };
const withOverrides = (overrides) =>
  buildTitleFilterWithOverrides(TITLE_FILTER, buildTitleFilterOverrides(overrides));

const filter = withOverrides([
  { companies: ['uwaterloo', 'UBC'], positive_extra: ['Administrator', 'Coordinator', 'Registrar'] },
]);

test('a listed company also matches on positive_extra, whatever the case of its slug', () => {
  assert.equal(filter('Program Administrator', 'uwaterloo'), true);
  assert.equal(filter('Program Administrator', 'UBC'), true);
  assert.equal(filter('Program Administrator', 'ubc'), true);
});

test('the global negative list still rejects a positive_extra match', () => {
  assert.equal(filter('Administrator Intern', 'uwaterloo'), false);
});

test('a company that is not listed, or not given, gets the global filter only', () => {
  for (const company of ['some-other-company', undefined]) {
    assert.equal(filter('Program Administrator', company), false, String(company));
    assert.equal(filter('Instructional Designer', company), true, String(company));
  }
});

test('an empty or missing positive_extra adds nothing', () => {
  const empty = withOverrides([
    { companies: ['uwaterloo'], positive_extra: [] },
    { companies: ['fanshawec'] },
  ]);
  assert.equal(empty('Program Administrator', 'uwaterloo'), false);
  assert.equal(empty('Program Administrator', 'fanshawec'), false);
});

test('malformed overrides are ignored', () => {
  assert.equal(buildTitleFilterOverrides('not-an-array').size, 0);
  assert.equal(buildTitleFilterOverrides([
    null,
    42,
    { companies: 'not-an-array' },
    { companies: 'not-an-array', positive_extra: ['Administrator'] },
    { companies: ['x'], positive_extra: 'not-an-array' },
  ]).size, 0);
});

test('with no overrides configured the global filter decides alone', () => {
  const none = withOverrides(undefined);
  assert.equal(none('Coordinator', 'uwaterloo'), false);
  assert.equal(none('EdTech Lead', 'uwaterloo'), true);
  assert.equal(none('EdTech Intern', 'uwaterloo'), false);
});
