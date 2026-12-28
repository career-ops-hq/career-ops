// tests/openrouter-portals-schema.test.mjs — openrouter-runner.mjs reads the same
// portals.yml as scan.mjs. If the schema moves and the runner does not follow, it
// scans zero companies without an error. Title matching against scan.mjs:
// tests/title-filter-word-prefix.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parsePortals } from '../openrouter-runner.mjs';
import { ROOT } from './helpers.mjs';

test('the runner finds companies and title keywords in the shipped portals.example.yml', () => {
  const { companies, titleMatches } = parsePortals(readFileSync(join(ROOT, 'templates', 'portals.example.yml'), 'utf8'));
  assert.ok(companies.length > 0);
  for (const { name, api } of companies) {
    assert.notEqual(name, 'Unknown', api);
    assert.equal(new URL(api).protocol, 'https:', name);
  }
  assert.equal(titleMatches('AI Engineer'), true);
  assert.equal(titleMatches('Forklift Operator'), false);
});

test('the runner takes enabled companies that have an api endpoint', () => {
  const { companies } = parsePortals([
    'tracked_companies:',
    '  - { name: Acme, api: "https://api.example.com/acme" }',
    '  - { name: Off, api: "https://api.example.com/off", enabled: false }',
    '  - { name: Page only, careers_url: "https://example.com/careers" }',
  ].join('\n'));
  assert.deepEqual(companies, [{ name: 'Acme', api: 'https://api.example.com/acme' }]);
});
