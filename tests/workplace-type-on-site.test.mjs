// English spellings of on-site in a dedicated workplaceType field.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWorkplaceType } from '../providers/_workplace-type.mjs';

test('workplace type: "On site" and "On-Site" are onsite', () => {
  for (const v of ['On site', 'ON SITE', ' on site ', 'On-Site', 'onsite', 'Onsite']) {
    assert.equal(normalizeWorkplaceType(v), 'onsite', v);
  }
});

test('workplace type: "on_site" and "In-Office" are onsite', () => {
  for (const v of ['on_site', 'ON_SITE', 'In-Office', 'in office', 'In_Office', 'IN OFFICE']) {
    assert.equal(normalizeWorkplaceType(v), 'onsite', v);
  }
});

test('workplace type: longer phrases and other labels stay undefined', () => {
  for (const v of ['On site in Berlin', 'On-site Engineer', 'In-office days 3', 'In the office', 'office', 'In-Office, Remote', '']) {
    assert.equal(normalizeWorkplaceType(v), undefined, v);
  }
  assert.equal(normalizeWorkplaceType('Remote'), 'remote');
  assert.equal(normalizeWorkplaceType('Hybrid'), 'hybrid');
});
