// tests/closing-soon-turkish-status.test.mjs — an uppercase Turkish status
// (DEĞERLENDİRİLDİ) must match its states.yml alias and be checked, and
// --status must accept it (#9995). "İ".toLowerCase() leaves a combining dot
// (U+0307), so bare toLowerCase() never matched the "değerlendirildi" alias.
// closing-soon.mjs now folds with foldStatusInput(), the same helper the
// rest of the tracker uses, so no alias carrying U+0307 is needed.
//
// Run:  node --test tests/closing-soon-turkish-status.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { computeClosingSoon, loadStateLookup, resolveStatusFilter } from '../closing-soon.mjs';

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n';
const TODAY = new Date('2026-12-24T00:00:00Z');

test('uppercase Turkish status row is checked like its lowercase alias', () => {
  for (const status of ['DEĞERLENDİRİLDİ', 'değerlendirildi', 'Evaluated']) {
    const tracker = HEADER + `| 1 | 2026-12-20 | Acme | Eng | 4.0/5 | ${status} | ❌ | | closes 2026-12-26 |\n`;
    const result = computeClosingSoon(tracker, { today: TODAY, statuses: ['Evaluated'] });
    assert.equal(result.rowsChecked, 1, status);
    assert.equal(result.closingSoon.length, 1, status);
    assert.equal(result.closingSoon[0].company, 'Acme', status);
  }
});

test('--status resolves the uppercase Turkish spellings to Evaluated', () => {
  assert.deepEqual([...resolveStatusFilter('DEĞERLENDİRİLDİ')], ['Evaluated']);
  assert.deepEqual([...resolveStatusFilter('Değerlendirildi, Applied')], ['Evaluated', 'Applied']);
});

test('states.yml carries no U+0307 alias: the fold does the work, not an alias', () => {
  const yaml = readFileSync(new URL('../templates/states.yml', import.meta.url), 'utf-8');
  assert.equal(yaml.normalize('NFD').includes('\u0307'), false);
  // The plain lowercase alias is still what an uppercase cell folds down to.
  const lookup = loadStateLookup();
  assert.equal(lookup.get('değerlendirildi'), 'Evaluated');
});
