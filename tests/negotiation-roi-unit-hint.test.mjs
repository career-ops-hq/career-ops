// tests/negotiation-roi-unit-hint.test.mjs — when cv.md states a time
// reduction with no unit on its second number, the warning says so.
//
// The gate needs the unit on both numbers in cv.md. A story and a cv.md bullet
// that both say "from 8 hours to 2" were excluded with "no matching figure
// found verbatim in cv.md", which is not what the user sees in the two files.
// The claim still stays excluded: a bare number can count something else, and
// only the user knows. The warning now quotes the cv.md line and says what to
// write there.
//
// Run: node --test tests/negotiation-roi-unit-hint.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, unitHints, verifyClaim } from '../negotiation-roi.mjs';

const claim = { type: 'time-reduction', before: { value: 8, unit: 'hours' }, after: { value: 2, unit: 'hours' } };

const story = (line, extra = []) => [
  '### [Process] Faster triage',
  '**S (Situation):** The team did this weekly.',
  '**T (Task):** Speed it up.',
  `**A (Action):** ${line}`,
  '**R (Result):** Saved time.',
  ...extra,
  '',
].join('\n');
const cv = (line) => `## Experience\n\n### Acme -- Remote\n\n**Engineer**\n2020-2024\n\n- ${line}\n`;
const hints = (result) => result.warnings.filter((w) => w.includes('no unit on the second'));

test('the same sentence with no second unit stays excluded, and the warning names the cv.md line', () => {
  const line = 'I cut triage from 8 hours to 2 by scripting the intake.';
  const result = analyze(story(line), cv(line), { wage: 50 });
  assert.equal(result.verified, 0);
  assert.equal(result.excludedUnverified, 1);
  assert.deepEqual(result.calculable, []);
  assert.equal(hints(result).length, 1);
  assert.match(hints(result)[0], /"I cut triage from 8 hours to 2 by scripting the intake\."/);
  assert.match(hints(result)[0], /write its unit in that line of cv\.md \(for example "2 hours"\)/);
});

test('with the unit written in cv.md the claim verifies and there is no hint', () => {
  const result = analyze(
    story('I cut triage from 8 hours to 2 by scripting the intake.'),
    cv('I cut triage from 8 hours to 2 hours by scripting the intake.'),
    { wage: 50 },
  );
  assert.equal(result.verified, 1);
  assert.equal(result.excludedUnverified, 0);
  assert.deepEqual(hints(result), []);
});

test('a bare second number verifies nothing, whatever follows it', () => {
  for (const line of [
    'Cut triage from 8 hours to 2.',
    'Cut triage from 8 hours to 2 by scripting the intake.',
    'Moved 8 hours of on-call to 2 engineers.',
    'Cut triage from 8 hours down to 2, freeing the on-call engineer.',
  ]) {
    assert.equal(verifyClaim(claim, line).verified, false, line);
  }
});

test('the hint needs the same two numbers, the second with no unit', () => {
  for (const line of [
    'Cut triage from 8 hours to 2.',
    'Cut triage from 8 hours to 2',
    'Cut triage from 8h → 2 with a script.',
    'Cut triage (from 8 hours down to 2) at Acme.',
  ]) {
    assert.deepEqual(unitHints(claim, cv(line)), [line], line);
  }
  for (const line of [
    'Cut triage from 8 hours to 2.5 by scripting the intake.',
    'Scaled from 8 hours to 2,000 requests.',
    'Cut triage from 8 hours to 2:30.',
    'Cut triage from 8 hours to 20.',
    'Cut triage from 18 hours to 2.',
    'Cut triage from 8 hours to 2/3 hours.',
    'Cut triage from 8 hours to 2½ hours.',
    'Cut triage from 8 hours to 2 1/2 hours.',
    'Cut triage from 8 hours to 2 and a half hours.',
    'Cut triage from 8 hours to 2 and 3/4.',
    'Cut triage from 8.0 hours to 2.',
    'Cut triage from 8 hours to 2.0.',
    'Cut triage from 08 hours to 2.',
    'Cut triage from 8 hours to 2⅜ hours.',
    'Cut triage from 8 hours to 2⅝ hours.',
    'Cut triage from 8 hours to 2 ⅞.',
    'Cut triage from 8 hours to 2 and one eighth hours.',
    'Cut triage from 8 hours to 2 and three fifths.',
    'Cut triage from 8 hours to 2 and ⅜ hours.',
    'Cut triage from 8 hours to 2 minutes.',
    'Cut triage from 8 hours to 2 hours.',
    'Covered 8 hours of on-call. Promoted to 2.',
    'Ran 8 workshops and 2 trainings.',
  ]) {
    assert.deepEqual(unitHints(claim, cv(line)), [], line);
  }
});

test('a long cv.md sentence is quoted whole, so the phrase to edit is in it', () => {
  const line = `Led the support platform migration across ${'several regional teams and '.repeat(8)}cut triage from 8 hours to 2 by scripting the intake.`;
  const result = analyze(story('I cut triage from 8 hours to 2.'), cv(line), { wage: 50 });
  assert.ok(line.length > 200);
  assert.ok(hints(result)[0].includes(`"${line}"`));
});

test('the hint names minutes when the story says minutes', () => {
  const result = analyze(
    story('I cut triage from 8 hours to 30 minutes by scripting the intake.'),
    cv('Cut triage from 8 hours to 30 by scripting the intake.'),
    { wage: 50 },
  );
  assert.equal(result.verified, 0);
  assert.match(hints(result)[0], /for example "30 minutes"/);
});

test('no hint without that cv.md line, for a percentage, or for a story the user cannot confirm', () => {
  const line = 'I cut triage from 8 hours to 2 by scripting the intake.';
  const none = analyze(story(line), cv('Built the intake scripts.'), { wage: 50 });
  assert.equal(none.excludedUnverified, 1);
  assert.deepEqual(hints(none), []);

  const percent = analyze(story('I reduced triage time by 60%.'), cv('Cut triage from 8 hours to 2.'), { wage: 50 });
  assert.equal(percent.excludedUnverified, 1);
  assert.deepEqual(hints(percent), []);

  const cannotConfirm = analyze(story(line, ['**Provenance:** user-cannot-confirm']), cv(line), { wage: 50 });
  assert.equal(cannotConfirm.excludedCannotConfirm, 1);
  assert.deepEqual(hints(cannotConfirm), []);
});

test('two stories with the same cv.md line get one hint', () => {
  const line = 'I cut triage from 8 hours to 2 by scripting the intake.';
  const result = analyze(story(line) + story(line), cv(line), { wage: 50 });
  assert.equal(result.excludedUnverified, 2);
  assert.equal(hints(result).length, 1);
});
