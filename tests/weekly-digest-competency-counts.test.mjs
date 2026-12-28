// tests/weekly-digest-competency-counts.test.mjs — the digest's competency
// rollup counts interviews, not mentions.
//
// Two ways it counted mentions on main:
//
// 1. A tag written twice in one session's annotation (`<!-- competency: sql,
//    SQL -->`) counted twice, so ONE screen interview was reported under
//    "Recurring competencies this week (2x)". Recurrence is the whole point of
//    that list, and it was being claimed from a single conversation.
// 2. An annotation inside a fenced code block counted as a real one. A session
//    whose notes quote the annotation as an example (the debrief tool's README
//    shows the syntax) reported that tag as a competency of the interview.
//    extractGapsByCompany() already ignores fenced code for the same reason, so
//    the digest read its two annotation kinds differently.
//
// Run:  node --test tests/weekly-digest-competency-counts.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildDigest, computeWeeklyDigest, parseSessionFile } from '../weekly-digest.mjs';

const session = ({ company = 'Acme', role = 'Product Manager', round = 'screen', date = '2026-12-21', body = '' } = {}) => [
  '---',
  `company: ${company}`,
  `role: ${role}`,
  `round: ${round}`,
  `date: ${date}`,
  'source: recruiter',
  '---',
  '',
  body,
].join('\n');

function sessionsDir(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'cops-digest-tags-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

test('a tag written twice in one annotation is one competency of that interview', () => {
  const parsed = parseSessionFile(session({ body: '<!-- competency: sql, SQL -->\nTalked about SQL.' }));
  assert.deepEqual(parsed.competencyTags, ['sql']);
});

test('one interview never fills the recurring list, however often it names a tag', () => {
  const parsed = parseSessionFile(session({
    body: [
      '<!-- competency: sql, SQL -->',
      'Talked about SQL.',
      '<!-- competency: sql -->',
      'More SQL.',
    ].join('\n'),
  }));
  const digest = buildDigest([{ ...parsed, file: 'acme-pm-screen-2026-12-21.md' }]);

  assert.deepEqual(digest.competencyTagCounts, [{ tag: 'sql', count: 1 }]);
  assert.deepEqual(digest.recurringCompetencies, [], 'a single interview cannot make a competency recurring');
});

test('a tag inside a fenced code block is an example, not a competency', () => {
  const parsed = parseSessionFile(session({
    body: [
      'Notes. The debrief tool writes annotations like this:',
      '',
      '```',
      '<!-- competency: kubernetes -->',
      '```',
      '',
      'That was just an example from the README.',
      '',
      '<!-- competency: pricing -->',
      'Real annotation.',
    ].join('\n'),
  }));
  assert.deepEqual(parsed.competencyTags, ['pricing']);
});

test('a tilde fence and a fence inside a list item are skipped too', () => {
  const parsed = parseSessionFile(session({
    body: [
      '~~~',
      '<!-- competency: terraform -->',
      '~~~',
      '',
      '1. A step that quotes the syntax:',
      '',
      '   ```',
      '   <!-- competency: golang -->',
      '   ```',
      '',
      '<!-- competency: discovery -->',
      'Real annotation.',
    ].join('\n'),
  }));
  assert.deepEqual(parsed.competencyTags, ['discovery']);
});

test('a tag that recurs across two interviews is still reported as recurring', (t) => {
  const dir = sessionsDir(t, {
    'acme-pm-screen-2026-12-21.md': session({ round: 'screen', date: '2026-12-21', body: '<!-- competency: pricing -->\nOne.' }),
    'acme-pm-onsite-2026-12-23.md': session({ round: 'onsite', date: '2026-12-23', body: '<!-- competency: Pricing, pricing -->\nTwo.' }),
  });
  const digest = computeWeeklyDigest({ from: '2026-12-21', to: '2026-12-27', sessionsDir: dir, questionBankPath: join(dir, 'absent.md') });

  assert.deepEqual(digest.competencyTagCounts, [{ tag: 'pricing', count: 2 }]);
  assert.deepEqual(digest.recurringCompetencies, [{ tag: 'pricing', count: 2 }]);
});
