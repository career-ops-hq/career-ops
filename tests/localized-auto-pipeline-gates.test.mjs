// tests/localized-auto-pipeline-gates.test.mjs — every translated
// auto-pipeline carries the gates and routes the English mode has.
//
// modes/tr/auto-pipeline.md drifted for months with no blacklist gate (#1742),
// no dealbreaker gate and no LinkedIn loading guard (#4121): a user whose
// language.modes_dir points at a market set evaluated postings the English
// mode stops on. i18n-drift.mjs only counts headings and exits 0, so it never
// failed. These tokens are file names, commands, issue numbers and machine
// lines that stay in English in every translation, so the check survives one
// without judging its prose.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers.mjs';

const REQUIRED = [
  '#1742',
  '#4121',
  '#6166',
  '(draft)',
  'Dealbreaker gate',
  'GitHub evidence freshness',
  'Agency confirmation handoff',
  'capture-jd.mjs --find',
  'community-asks.mjs next',
  'confirm-at-employer.mjs',
  'data/blacklist.md',
  'evaluation-cache.mjs --invalidate',
  'merge-tracker.mjs',
  'modes/text.md',
  'needs_confirmation: blacklist',
  'needs_confirmation: jd_unavailable',
  'needs_confirmation: posting_closed',
  'scan.extractor',
];

const english = readFileSync(join(ROOT, 'modes', 'auto-pipeline.md'), 'utf8');

const localized = readdirSync(join(ROOT, 'modes'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => join('modes', entry.name, 'auto-pipeline.md'))
  .filter((path) => existsSync(join(ROOT, path)))
  .sort();

test('the English auto-pipeline still carries every token this check requires', () => {
  const stale = REQUIRED.filter((token) => !english.includes(token));
  assert.deepEqual(stale, [], `drop or update tokens English no longer has: ${stale.join(', ')}`);
});

test('at least one localized auto-pipeline exists to check', () => {
  assert.ok(localized.length > 0, 'no modes/<lang>/auto-pipeline.md found');
});

for (const path of localized) {
  test(`${path} carries every gate and route of modes/auto-pipeline.md`, () => {
    const source = readFileSync(join(ROOT, path), 'utf8');
    const missing = REQUIRED.filter((token) => !source.includes(token));
    assert.deepEqual(missing, [], `${path} is missing: ${missing.join(', ')}`);
  });
}
