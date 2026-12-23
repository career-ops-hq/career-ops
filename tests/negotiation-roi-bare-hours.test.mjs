// tests/negotiation-roi-bare-hours.test.mjs — "8 hours to 2" in cv.md verifies
// the same words in the story bank.
//
// The header of negotiation-roi.mjs names "8 hours to 2" as a claim it reads:
// the second number inherits the unit. Extraction did that, the cv.md check did
// not, so the claim was dropped even when both files held the same sentence.
// The check is a safety gate, so a bare second number that counts something
// else must still not pass as hours.
//
// Run: node --test tests/negotiation-roi-bare-hours.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, verifyClaim } from '../negotiation-roi.mjs';

const claim = { type: 'time-reduction', before: { value: 8, unit: 'hours' }, after: { value: 2, unit: 'hours' } };

const story = (line) => [
  '### [Process] Faster triage',
  '**S (Situation):** The team did this weekly.',
  '**T (Task):** Speed it up.',
  `**A (Action):** ${line}`,
  '**R (Result):** Saved time.',
  '',
].join('\n');
const cv = (line) => `## Experience\n\n### Acme -- Remote\n\n**Engineer**\n2020-2024\n\n- ${line}\n`;

test('the same "8 hours to 2" sentence in both files is verified and priced', () => {
  const line = 'I cut triage from 8 hours to 2 by scripting the intake.';
  const result = analyze(story(line), cv(line), { wage: 50 });
  assert.equal(result.verified, 1);
  assert.equal(result.excludedUnverified, 0);
});

test('the second unit may be left out wherever the clause ends or goes on', () => {
  for (const line of [
    'Cut triage from 8 hours to 2.',
    'Cut triage from 8 hours to 2',
    'Cut triage from 8 hours down to 2, freeing the on-call engineer.',
    'Cut triage from 8h → 2 with a script.',
    'Cut triage from 8 hours to 2 and documented the steps.',
    'Cut triage (from 8 hours to 2) at Acme.',
    'Cut triage from 8 hours to 2: a big improvement.',
    'Cut the release from 8 hours to 2 every two weeks.',
    'Cut processing from 8 hours to 2 every 12 hours.',
    'Cut processing from 8 hours to 2 every 1.5 days.',
    'Cut processing from 8 hours to 2 every twenty-one days.',
    'Cut the release from 8 hours to 2 every couple of weeks.',
    'Cut processing from 8 hours to 2 by 3D printing.',
    'Cut the release from 8 hours to 2 for a three-day sprint.',
    'Cut processing from 8 hours to 2 every one-and-a-half days.',
    'Cut processing from 8 hours to 2 every one and a half days.',
    'Cut processing from 8 hours to 2 every 1 and a half days.',
    'Cut processing from 8 hours to 2 every 1½ days.',
    'Cut processing from 8 hours to 2 every 1/2 day.',
    'Cut processing from 8 hours to 2 every 2-3 days.',
    'Cut processing from 8 hours to 2 every two to three weeks.',
    'Cut processing from 8 hours to 2 every 2 or 3 days.',
    'Cut triage from 8 hours to 2, a 75% cut.',
    'Cut triage from 8 hours to 2, saving $3,000 a month.',
    'Cut triage from 8 hours to 2 with 3x faster deploys.',
  ]) {
    assert.equal(verifyClaim(claim, line).verified, true, line);
  }
});

test('a bare second number that counts something else is not hours', () => {
  for (const line of [
    'Moved 8 hours of on-call to 2 engineers.',
    'Cut an 8 hours job to 2 scripts.',
    'Scaled from 8 hours to 2,000 requests.',
    'Cut triage from 8 hours to 2.5 by scripting the intake.',
    'Moved 8 hours of work to 2 and 3 person teams.',
    'Moved 8 hours of work to 2 and three person teams.',
    'Moved 8 hours of on-call to 2 with 3 engineers.',
    'Moved 8 hours of on-call to 2 with a dozen engineers.',
    'Moved 8 hours of on-call to 2 with twenty-one engineers.',
    'Moved 8 hours of on-call to 2 with 1.5 engineers.',
    'Moved 8 hours of work to 2 and three-person teams.',
    'Moved 8 hours of work to 2 and twenty-one-person teams.',
    'Moved 8 hours of on-call to 2 with 1 and a half engineers.',
    'Moved 8 hours of on-call to 2 with 2-3 engineers.',
    'Moved 8 hours of on-call to 2 with two to three engineers.',
    'Cut triage from 8 hours to 2 and a half.',
    'Cut triage from 8 hours to 2 and a half by scripting the intake.',
    'Cut triage from 8 hours to 2-and-a-half.',
    'Cut triage from 8 hours to 2½.',
    'Cut triage from 8 hours to 2 1/2.',
    'Cut triage from 8 hours to 2 and 3/4 hours.',
    'Cut triage from 8 hours to 2 and three quarters.',
    'Cut triage from 8 hours to 2 and 30 minutes.',
    'Cut triage from 8 hours to 2 and ¾ hours.',
    'Moved 8 hours of work to 2; three engineers took the rest.',
    'Moved 8 hours of work to 2 and another 3 engineers.',
    'Moved 8 hours of work to 2 and then 3 engineers.',
    'Moved 8 hours of work to 2, 3 and 4 person teams.',
    'Moved 8 hours of on-call to 2 with over a dozen engineers.',
    'Moved 8 hours of on-call to 2 every week across 3 teams.',
    'Moved 8 hours of on-call to 2 every 1.5 days with 3 engineers.',
    'Cut triage from 8 hours to 2:30.',
    'Cut triage from 8 hours to 2 days.',
    'Cut triage from 8 hours to 2 minutes.',
    'Cut triage from 18 hours to 2.',
    'Cut triage from 8 hours to 20.',
  ]) {
    assert.equal(verifyClaim(claim, line).verified, false, line);
  }
});

test('the two numbers must still share a sentence', () => {
  assert.equal(verifyClaim(claim, 'Covered 8 hours of on-call. Promoted to 2.').verified, false);
});
