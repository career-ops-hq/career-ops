// merge-tracker.mjs: the number a new row gets. Workers reserve numbers in order
// and finish out of order, so a reserved number stays valid while it is free, and
// a taken one is never used twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addition, only, trackerFixture } from './helpers/merge-fixture.mjs';

test('a number held by a row that reads like a header is taken (#1704)', async (t) => {
  const f = trackerFixture(t, { rows: [[9, '2026-01-02', 'Empresa Digital SA', 'Analyst', '3.5/5', 'Evaluated', '❌', '—', 'original']] });
  await f.merge({ '001.tsv': addition({ num: 9, company: 'NewCo', role: 'Fresh Role', score: '2.9/5' }) });
  assert.deepEqual(only(f.rows(), 'Company', '#').sort(), [['Empresa Digital SA', '9'], ['NewCo', '10']]);
});

test('a free number below the highest is kept, and a taken one is replaced with a warning (#1733)', async (t) => {
  const f = trackerFixture(t, { rows: [[10, '2026-01-10', 'LaterCo', 'Engineer', '4.0/5', 'Evaluated', '❌', '—', 'finished first']] });
  await f.merge({ '005-early.tsv': addition({ num: 5, company: 'EarlyCo', role: 'Engineer', score: '4.1/5', report: '[5](reports/005-early.md)' }) });
  assert.deepEqual(only(f.rows(), 'Company', '#').sort(), [['EarlyCo', '5'], ['LaterCo', '10']]);

  const printed = await f.merge({ '005-collision.tsv': addition({ num: 5, company: 'CollisionCo', role: 'Analyst', score: '3.8/5' }) });
  assert.deepEqual(only(f.rows(), 'Company', '#').sort(), [['CollisionCo', '11'], ['EarlyCo', '5'], ['LaterCo', '10']]);
  assert.match(printed, /#5[^\n]*(?:already|collision)[^\n]*#11/i);
});
