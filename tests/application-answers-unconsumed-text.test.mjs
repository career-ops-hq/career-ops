import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upsertApplicationAnswersSection } from '../application-answers.mjs';

const snap = { state: 'submitted', date: '2026-12-01', freeText: [{ question: 'Why us?', answer: 'Because.' }], selections: [], fieldValues: [], files: [] };
const sealed = upsertApplicationAnswersSection('# Report\n\nbody\n', snap);

test('text outside the answer groups is never dropped by a rewrite', () => {
  const edits = {
    'before the metadata': sealed.replace('**Date:**', 'Recruiter said: call back Friday.\n\n**Date:**'),
    'before the first group': sealed.replace('### Free-text answers', 'Manual note: salary agreed.\n\n### Free-text answers'),
  };
  for (const [where, report] of Object.entries(edits)) {
    for (const state of ['filled', 'submitted']) {
      assert.throws(
        () => upsertApplicationAnswersSection(report, { ...snap, state, freeText: [{ question: 'Why us?', answer: 'Changed.' }] }),
        /outside the answer groups/,
        `${where} (${state})`,
      );
    }
  }
});

test('an identical replay still no-ops and a clean section still versions', () => {
  assert.equal(upsertApplicationAnswersSection(sealed, snap), sealed);
  const next = upsertApplicationAnswersSection(sealed, { ...snap, state: 'filled', freeText: [{ question: 'Why us?', answer: 'Changed.' }] });
  assert.match(next, /\*\*Version:\*\* 2/);
  assert.match(next, /Because\./);
  const again = upsertApplicationAnswersSection(next, { ...snap, state: 'filled', freeText: [{ question: 'Why us?', answer: 'Third.' }] });
  assert.match(again, /\*\*Version:\*\* 3/);
});
