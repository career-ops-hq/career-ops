// tests/story-provenance-wrapped-cv.test.mjs — a figure in a soft-wrapped
// cv.md bullet still traces.
//
// Pandoc wraps a long bullet at 72 columns onto indented continuation lines,
// and sentenceBounds() ended a sentence at every line break. A cv.md bullet
// whose context words or second range endpoint sat on the continuation line
// was read as two sentences, so a story-bank figure that cv.md states in full
// fell to `supportedByResume`, and was handed to the user to confirm.
//
// Run:  node --test tests/story-provenance-wrapped-cv.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyStoryBank } from '../story-provenance-check.mjs';

function story(result) {
  return [
    '### [Delivery] Release work',
    '**S (Situation):** Things were slow.',
    '**T (Task):** Speed them up.',
    '**A (Action):** Rebuilt things.',
    `**R (Result):** ${result}`,
    '**Reflection:** Small steps.',
    '**Best for questions about:** delivery',
    '',
  ].join('\n');
}

/** Bucket name a single-claim classification landed in. */
function verdict(storyBank, cv) {
  const out = classifyStoryBank(storyBank, cv);
  const hits = Object.entries(out).filter(([, items]) => items.length);
  assert.equal(hits.length, 1, `expected one claim, got ${JSON.stringify(out)}`);
  assert.equal(hits[0][1].length, 1);
  return hits[0][0];
}

const percentStory = story('Cut deploy time 40% on the payments release pipeline.');
const rangeStory = story('Reduced manual reconciliation from 8 hours to 2 hours per week.');

test('a percentage whose context words sit on the line above it traces', () => {
  const cv = [
    '## Experience',
    '',
    '- Rebuilt the release pipeline for the payments platform and cut deploy',
    '  time 40% across twelve services.',
    '',
  ].join('\n');
  assert.equal(verdict(percentStory, cv), 'existing');
});

test('an hour range split across a wrapped bullet traces', () => {
  const cv = [
    '## Experience',
    '',
    '- Reduced manual reconciliation from 8 hours to',
    '  2 hours per week with a nightly matching job.',
    '',
  ].join('\n');
  assert.equal(verdict(rangeStory, cv), 'existing');
});

test('a CRLF cv.md with tab-indented continuations traces the same way', () => {
  const cv = '## Experience\r\n\r\n- Reduced manual reconciliation from 8 hours to\r\n\t2 hours per week.\r\n';
  assert.equal(verdict(rangeStory, cv), 'existing');
});

test('separate bullets stay separate sentences', () => {
  // Two facts, not an 8-to-2-hours reduction: a nested bullet and a sibling
  // bullet each open a list item, so neither joins the line above.
  for (const second of ['  - 2 hours per week of reconciliation review.', '- 2 hours per week of reconciliation review.']) {
    const cv = ['## Experience', '', '- Reduced manual reconciliation to 8 hours', second, ''].join('\n');
    assert.notEqual(verdict(rangeStory, cv), 'existing', second);
  }
});
