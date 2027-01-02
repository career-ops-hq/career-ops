// A headerless addition has status before score and the tracker has score before
// status. The score is told by what it looks like, and a pair that cannot be told
// apart is skipped, never guessed (#1427).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { looksLikeScoreCell, resolveScoreStatus } from '../tracker-parse.mjs';
import { addition, only, trackerFixture } from './helpers/merge-fixture.mjs';

test('looksLikeScoreCell takes scores and the "no score" marks, and no status', () => {
  for (const cell of ['4.2/5', '5/5', 'N/A', 'DUP', '**3.5/5**', '—', '-']) assert.equal(looksLikeScoreCell(cell), true, cell);
  for (const cell of ['Evaluated', 'Applied', '']) assert.equal(looksLikeScoreCell(cell), false, cell);
});

test('resolveScoreStatus reads either order, and refuses a pair it cannot tell apart', () => {
  for (const [score, status] of [['4.2/5', 'Evaluated'], ['—', 'Rejected']]) {
    for (const pair of [[status, score], [score, status]]) {
      const got = resolveScoreStatus(...pair);
      assert.deepEqual([got?.score, got?.status], [score, status], pair.join(', '));
    }
  }
  for (const pair of [['Evaluated', 'Applied'], ['4.2/5', '5/5'], ['—', '-'], ['—', 'N/A']]) {
    assert.equal(resolveScoreStatus(...pair), null, pair.join(', '));
  }
});

test('a swapped addition lands in the right columns, a bold score loses its bold, and an unclear one is skipped', async (t) => {
  const f = trackerFixture(t, { rows: [[1, '2026-01-04', 'AnchorCo', 'Platform Engineer', '4.0/5', 'Evaluated', '❌', '—', 'existing']] });
  await f.merge({
    '002.tsv': addition({ num: 2, company: 'SwapCo', role: 'Data Engineer', status: '4.6/5', score: 'Evaluated' }),
    '003.tsv': addition({ num: 3, company: 'AmbigCo', role: 'Analyst', status: 'Evaluated', score: 'Applied' }),
    '004.tsv': addition({ num: 4, company: 'BoldCo', role: 'SRE', score: '**4.7/5**' }),
  });
  assert.deepEqual(only(f.rows(), 'Company', 'Score', 'Status').sort(), [
    ['AnchorCo', '4.0/5', 'Evaluated'],
    ['BoldCo', '4.7/5', 'Evaluated'],
    ['SwapCo', '4.6/5', 'Evaluated'],
  ]);
});
