// The usual closing sentence of an ATS rejection names the application or the
// candidacy it refuses. After an interview the same mail also says "interviewing
// with us", which is an invite phrase, so the rejection was read as an invite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyEmail } from '../invite-match.mjs';

const REFUSALS = [
  'We will not be moving forward with your application.',
  'We won\u2019t be moving forward with your candidacy at this time.',
  'We have made the decision to not move forward with your application.',
  'We have decided not to proceed with your application at this time.',
  'We\u2019ve decided not to proceed with your application.',
  'We have made the decision to not move forward with your candidacy.',
  'We\u2019ve made the decision to not move forward with your application.',
  'We will not be proceeding with your candidacy.',
  'We won\u2019t be proceeding with your application.',
  'We have decided to proceed with other candidates.',
  'We decided to proceed with other candidates.',
  'We decided not to proceed with your application.',
  'We made the decision to not move forward with your candidacy.',
  'The hiring team will not be moving forward with your application.',
  'We regret to inform you that you won\u2019t be proceeding with your application.',
  'If you wonder why we will not be moving forward with your application, reply to this email.',
  'If you wonder why we decided not to proceed with your application, reply to this email.',
  'If you do not know why we will not be moving forward with your application, reply to this email.',
  'We will not be moving forward with your application at this time and will keep your resume on file until a new role opens.',
  'We will not be moving forward with your application at this time, so your profile stays on file until 2028.',
  'We will not be moving forward with your application (we will keep it on file until 2028).',
  'We will not be moving forward with your application (your data stays on file until 2028).',
  'We will not be moving forward with your application - your data stays on file until 2028.',
  'If you have not already heard, we will not be moving forward with your application.',
  'We keep your details unless you ask us to delete them, but we will not be moving forward with your application.',
  'Please reply if you have questions; the hiring team will not be proceeding with your application.',
  'Please reply if you have questions\n\nThe hiring team will not be proceeding with your application.',
  'If you ask, the hiring team decided not to move forward and will not be proceeding with your application.',
];

for (const refusal of REFUSALS) {
  test(`"${refusal}" is a rejection, also after an interview`, () => {
    for (const text of [refusal, `Thank you for interviewing with us last week. ${refusal}`]) {
      const { classification, phraseStrength } = classifyEmail(text);
      assert.deepEqual([classification, phraseStrength], ['rejection', 'strong'], text);
    }
  });
}

const PENDING = [
  'Unless we hear from you by Friday, we will not be moving forward with your application.',
  'If we do not hear from you by Friday, we will not be moving forward with your application.',
  'We will not be moving forward with your application until we receive your transcript.',
  'If you don\u2019t reply by Friday, we won\u2019t be proceeding with your application.',
  'Should we not hear from you by Friday, we will not be proceeding with your candidacy.',
  'We will not be proceeding with your application for the Backend Engineer role unless you send us your transcript.',
  'We will not be moving forward with your application if we do not hear from you by Friday.',
  'We will not be moving forward with your application at this stage, unless we hear from you by Friday.',
  'We will not be moving forward with your application (REF-123) until we receive your transcript.',
  'We will not be moving forward with your application (unless we hear from you by Friday).',
  'We won\u2019t be proceeding with your application (not until we receive your transcript).',
  'We won\u2019t be proceeding with your application - not until we receive your transcript.',
  'If you have not heard from us by Friday, we will not be moving forward with your application.',
];

for (const notice of PENDING) {
  test(`"${notice}" is no rejection yet`, () => {
    assert.notEqual(classifyEmail(notice).classification, 'rejection');
  });
}

test('a filled position is a rejection only next to a second rejection phrase', () => {
  assert.equal(classifyEmail('We regret to inform you that the position has been filled.').classification, 'rejection');
  assert.equal(classifyEmail('The Support Lead position has been filled, so your interview with Sam moves to Friday.').classification, 'invite');
});

test('wording about something else than the application stays out', () => {
  for (const text of [
    'We will be moving forward with your application.',
    'The Q3 expansion will not be moving forward due to budget constraints.',
    'We are unable to move forward with your application until we receive your transcript.',
    'If you decide not to proceed with your application, please let us know before your interview with Sam.',
    'If you have made the decision to not move forward with your application, please let us know before your interview with Sam.',
    'If you won\u2019t be proceeding with your application, please let us know before your interview with Sam.',
    'If you will not be moving forward with your candidacy, please let us know before your interview with Sam.',
    'If you cannot attend and will not be proceeding with your application, please let us know before your interview with Sam.',
    'If we will not be proceeding with your application, we will tell you after your interview with Sam.',
    'If we decided not to proceed with your application, we will tell you after your interview with Sam.',
    'If we have decided to proceed with other candidates, we will tell you after your interview with Sam.',
    'Should you not be proceeding with your application, please let us know before your interview with Sam.',
    'We have not decided to proceed with other candidates, so your interview with Sam is still on.',
  ]) assert.notEqual(classifyEmail(text).classification, 'rejection', text);
});
