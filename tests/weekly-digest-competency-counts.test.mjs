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

test('an annotation whose tag list starts on the next line still counts', () => {
  const parsed = parseSessionFile(session({
    body: [
      '<!-- competency:',
      'sql, pricing -->',
      'Talked about both.',
    ].join('\n'),
  }));
  assert.deepEqual(parsed.competencyTags, ['sql', 'pricing']);
});

test('backticks inside an HTML comment do not open a fence', () => {
  const parsed = parseSessionFile(session({
    body: [
      '<!-- The debrief tool writes ``` fences around examples:',
      '     ```',
      '     competency: kubernetes',
      '     ```',
      '-->',
      '',
      '<!-- competency: sql -->',
      'Real annotation.',
    ].join('\n'),
  }));
  assert.deepEqual(parsed.competencyTags, ['sql'],
    'the example inside the comment is not a fence, so the real annotation still counts');
});

test('a fence inside a blockquote is skipped, and it ends with the quote', () => {
  const quoted = parseSessionFile(session({
    body: [
      '> ```',
      '> <!-- competency: kubernetes -->',
      '> ```',
      '',
      '<!-- competency: pricing -->',
      'Real annotation.',
    ].join('\n'),
  }));
  assert.deepEqual(quoted.competencyTags, ['pricing'], 'a quoted example is not a competency');

  const nested = parseSessionFile(session({
    body: [
      '> > ```',
      '> > <!-- competency: terraform -->',
      '> > ```',
      '',
      '<!-- competency: discovery -->',
      'Real annotation.',
    ].join('\n'),
  }));
  assert.deepEqual(nested.competencyTags, ['discovery'], 'a nested quote is skipped too');

  const unclosedQuote = parseSessionFile(session({
    body: [
      '> ```',
      '> an example that never closes its fence',
      '',
      '<!-- competency: sql -->',
      'A real annotation after the quote ended.',
    ].join('\n'),
  }));
  assert.deepEqual(unclosedQuote.competencyTags, ['sql'],
    'an unclosed fence inside a quote does not swallow the text after the quote');
});

test('buildDigest counts a session tag once even when the caller did not normalize it', () => {
  const digest = buildDigest([
    { company: 'Acme', role: 'PM', date: '2026-12-21', round: 'screen', source: 'debrief', competencyTags: ['SQL', ' sql '] },
  ]);
  assert.deepEqual(digest.competencyTagCounts, [{ tag: 'sql', count: 1 }]);
  assert.deepEqual(digest.recurringCompetencies, []);
});

test('a fence opened inside a list item or a quote follows its container', () => {
  // `- > ``` ` opens a fence inside a list item and inside a quote. A line that
  // is still indented into the item and still quoted is the fence's content.
  const indented = parseSessionFile(session({
    body: [
      '- > ```',
      '  > <!-- competency: kubernetes -->',
      '  > ```',
      '',
      '<!-- competency: sql -->',
      'Real annotation.',
    ].join('\n'),
  }));
  assert.deepEqual(indented.competencyTags, ['sql'], 'the example inside the list and the quote is skipped');

  // A line indented out of the list item has left the fence with it, so what it
  // holds is content again — the same rule that ends an unclosed fence on a
  // dedent below.
  const dedented = parseSessionFile(session({
    body: [
      '- ```',
      '  <!-- competency: kubernetes -->',
      '<!-- competency: pricing -->',
      'Real annotation.',
    ].join('\n'),
  }));
  assert.deepEqual(dedented.competencyTags, ['pricing'], 'a dedent out of the list item ends the fence');
});

test('a quoted fence marker inside a top-level fence is code, not a closer', () => {
  const parsed = parseSessionFile(session({
    body: [
      '```',
      '> ```',
      '> <!-- competency: kubernetes -->',
      '```',
      '',
      '<!-- competency: sql -->',
      'Real annotation.',
    ].join('\n'),
  }));
  assert.deepEqual(parsed.competencyTags, ['sql'],
    'the quoted marker stays inside the fence, so the example is hidden and the real annotation counts');
});

test('text after a comment terminator is content again', () => {
  const parsed = parseSessionFile(session({
    body: [
      '<!-- note',
      'note --> <!-- competency: sql -->',
      'Real annotation.',
    ].join('\n'),
  }));
  assert.deepEqual(parsed.competencyTags, ['sql']);
});

test('an indented marker is a fence only inside its container, and only 3 columns in', () => {
  // A list item numbered 10 leaves its content at column 4. A marker one column
  // in has left the item, so it is an ordinary top-level fence, and the
  // annotation after its closing marker counts.
  const afterItem = parseSessionFile(session({
    body: [
      '10. Example',
      ' ```',
      ' code',
      ' ```',
      ' <!-- competency: sql -->',
      'Real annotation.',
    ].join('\n'),
  }));
  assert.deepEqual(afterItem.competencyTags, ['sql']);

  // Four columns at top level is an indented code block, not a fence.
  const indentedCode = parseSessionFile(session({
    body: [
      '    ```',
      '    <!-- competency: kubernetes -->',
      '    ```',
      '',
      '<!-- competency: pricing -->',
      'Real annotation.',
    ].join('\n'),
  }));
  assert.deepEqual(indentedCode.competencyTags, ['kubernetes', 'pricing'],
    'an indented code block does not hide what follows it');

  // Four columns inside a list item whose content starts at column 2 is inside
  // that item, so it is a fence.
  const insideItem = parseSessionFile(session({
    body: [
      '- item',
      '',
      '    ```',
      '    <!-- competency: kubernetes -->',
      '    ```',
      '',
      '<!-- competency: sql -->',
      'Real annotation.',
    ].join('\n'),
  }));
  assert.deepEqual(insideItem.competencyTags, ['sql']);
});

test('a comment opened after a terminator keeps its backticks as text', () => {
  const parsed = parseSessionFile(session({
    body: [
      '<!-- note --> <!-- another note',
      '```',
      '-->',
      '',
      '<!-- competency: sql -->',
      'Real annotation.',
    ].join('\n'),
  }));
  assert.deepEqual(parsed.competencyTags, ['sql'],
    'the fence inside the second comment does not swallow the real annotation');
});
