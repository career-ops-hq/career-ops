// The pipeline key: every tab has a meaning, empty stages fold away, and a
// row with no usable score is not shown as a score.

import test from 'node:test';
import assert from 'node:assert/strict';
import { PIPELINE_TABS } from '../../src/lib/pipeline-navigation.mjs';
import { TAB_MEANING, tabMeaning, emptyStageTabs, scoreCell, scoreLegendSentence, NO_SCORE_KEY, NO_SCORE_TITLE } from '../../src/lib/pipeline-legend.mjs';
import { scoreLegend } from '../../src/lib/score-claims.mjs';

test('every pipeline tab has a one-sentence meaning', () => {
  for (const tab of PIPELINE_TABS) assert.ok(tabMeaning(tab).length > 10, `no meaning for ${tab}`);
  assert.deepEqual(Object.keys(TAB_MEANING).sort(), [...PIPELINE_TABS].sort());
  assert.equal(tabMeaning('NOPE'), '');
});

test('empty stage tabs fold away, but never the inbox, All, or the open tab', () => {
  const counts = { INBOX: 0, ALL: 0, EVALUATED: 47, DISCARDED: 28, SKIP: 533 };
  const empty = emptyStageTabs(counts, 'APPLIED');
  assert.deepEqual(empty, ['SPECULATIVE', 'RESPONDED', 'ASSESSMENT', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'TIMEOUT', 'OFFLINE']);
  assert.equal(emptyStageTabs(counts, 'INBOX').includes('APPLIED'), true);
});

test('the score legend lists every band best first, from the shared table', () => {
  assert.deepEqual(scoreLegend().map((b) => b.range), ['4.5 and up', '4.0 and up', '3.0 and up', 'below 3.0']);
  assert.equal(scoreLegendSentence(), '4.5 and up is strong apply, 4.0 and up is apply, 3.0 and up is maybe, below 3.0 is skip');
});

test('N/A, a dash and an empty cell are "No score", not a score', () => {
  for (const cell of ['N/A', '', '-', '—', null, undefined]) assert.deepEqual(scoreCell(cell), { scored: false, text: 'No score' });
  assert.deepEqual(scoreCell('4.1/5'), { scored: true, text: '4.1/5' });
  assert.deepEqual(scoreCell(' B+ '), { scored: true, text: 'B+' });
});

test('the All tab says it hides closed postings until the toggle is used', () => {
  assert.match(tabMeaning('ALL'), /Skipped and discarded roles are left out/);
  assert.match(tabMeaning('ALL'), /evaluated or speculative role whose posting has closed/);
  assert.match(tabMeaning('ALL'), /Show/);
});

test('the No score text does not say every unscored role is closed', () => {
  for (const text of [NO_SCORE_KEY, NO_SCORE_TITLE]) {
    assert.match(text, /no evaluation score/i);
    assert.match(text, /also show/);
  }
  assert.doesNotMatch(NO_SCORE_TITLE, /notes/);
  // A posting that closed stops at the liveness gate and never reaches the table.
  for (const text of [NO_SCORE_KEY, NO_SCORE_TITLE]) assert.doesNotMatch(text, /closed/);
});
