/**
 * tests/reply-matcher-conditional-invite.test.mjs: a receipt that says what
 * happens later ("If selected, a recruiter will contact you to schedule an
 * interview") is not an interview invitation (#10584). classifyReply() found
 * "schedule an interview" inside that sentence, so reply-watch proposed moving
 * the application to Interview. The French patterns already skipped such a
 * condition. A condition about the time, or one in another sentence, leaves an
 * invitation alone.
 *
 * Run: node test-all.mjs --only reply-matcher-conditional-invite
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyReply } from '../reply-matcher.mjs';
import { inviteEvidence } from '../lib/invite-evidence.mjs';

// A named sender counts towards an invitation, so each text is read from both.
const SENDERS = ['careers@acme.example', 'Jane Doe <jane.doe@acme.example>'];
const classify = (from, body, subject = 'We got your application') => classifyReply({ from, subject, body_snippet: body });

const LATER = [
  'Thank you for your interest. If selected, a recruiter will contact you to schedule an interview.',
  'If your background is a match, we will reach out to schedule an interview.',
  'Only shortlisted candidates will be contacted to schedule an interview.',
  'If you are shortlisted, you will receive an interview invitation by email.',
  'If you\u2019re selected to move forward, you will be invited to a video interview.',
  'Should your profile match our needs, we will contact you to schedule an interview.',
  'If we feel you are a good fit, the next step is a phone screen with our recruiter.',
  'If there is a fit, someone from our team will be in touch about a phone screen.',
  'We will schedule an interview if your experience matches the role.',
  'We will schedule an interview with you, if your experience matches the role.',
  'Once your application is reviewed, successful applicants will be invited to a video interview.',
  'Those selected will be contacted to schedule an interview.',
  'Candidates who are selected for the next stage will be invited to a video interview.',
  'If we are interested, we will contact you to schedule an interview.',
  'If you are a good match, a recruiter will contact you to schedule an interview.',
  'If we find that you have the right experience, we will schedule an interview.',
  'If the hiring team decides to move forward, a recruiter will contact you to schedule an interview.',
  'We will contact you to schedule an interview should your profile be selected.',
  'We will review your application to see if your experience matches the role and contact you to schedule an interview.',
  'If your application has been selected, we will contact you to schedule an interview.',
  'If you are one of the selected candidates, we will schedule an interview.',
  'We will contact selected candidates to schedule an interview.',
  'We only contact shortlisted candidates to schedule an interview.',
  'If we determine your application meets our requirements, we will contact you to schedule an interview.',
  'If your application is of interest to us, we will contact you to schedule an interview.',
  'If your application moves forward, we will contact you to schedule an interview.',
  'We will look at your CV and see if you are a good fit before we schedule an interview.',
  'We will check your application and see if your background is a match before we schedule an interview.',
  'We only contact shortlisted candidates. If you are on the shortlist, we will schedule an interview.',
  'Only shortlisted candidates will be contacted, so if you apply and you are selected, we will schedule an interview.',
  'We will schedule an interview with the selected candidates.',
  'In the event that you are selected, we will schedule an interview.',
  'If selected, a recruiter from Acme Inc. will contact you to schedule an interview.',
  'If\n selected,  a recruiter will contact you to schedule an interview.',
];

const INVITED = [
  'We would like to schedule an interview with you.',
  'If Tuesday works, let\u2019s schedule an interview.',
  'If you are still interested, we would like to schedule an interview.',
  'If your schedule allows, we would like to set up a phone screen this week.',
  'Your background is a match and we would like to schedule an interview.',
  'We would like to schedule an interview with you and, if successful, a second one with our CTO.',
  'We would like to schedule an interview with you. If selected, you would start in May.',
  'If selected you would start in May; first we would like to schedule an interview.',
  'We wondered if your experience matches the senior role, but we would like to schedule an interview for the other one.',
  'If we find a time that works for you, we would like to schedule an interview.',
  'If it is a good fit for your schedule, we would like to schedule an interview.',
  'If we see you are free on Tuesday, we would like to schedule an interview.',
  'We would like to schedule an interview with you and,  if successful, a second one with our CTO.',
  'If selected, you would start in May. we would like to schedule an interview.',
  'We would like to schedule an interview with you to see if your experience matches the role.',
  'We reviewed your application to see if your experience matches the role, and we would like to schedule an interview.',
  'You are one of the selected candidates and we would like to schedule an interview.',
  'As one of the shortlisted candidates, we would like to schedule an interview with you.',
  'If your application is still of interest to you, we would like to schedule an interview.',
  'We would like to schedule an interview to decide if you are a good fit.',
  'We would like to schedule an interview so we can see if your background is a match.',
  'We look forward to meeting you to check if there is a mutual fit and would like to schedule an interview.',
  'To see if your background is a match, we would like to schedule an interview.',
  'We would like to schedule an interview and see if your background is a match.',
  'We only contact shortlisted candidates, and you are on that shortlist, so we would like to schedule an interview with you.',
  'We only interview selected candidates and you are one of them, so we would like to schedule an interview.',
  'We would like to schedule an interview with the selected candidates, including you.',
];

for (const from of SENDERS) {
  for (const body of LATER) {
    test(`${from}: not an invitation: ${body}`, () => {
      const r = classify(from, body);
      assert.equal(r.suggestedTrackerUpdate, 'Needs Review', JSON.stringify(r));
    });
  }
  for (const body of INVITED) {
    test(`${from}: an invitation: ${body}`, () => {
      const r = classify(from, body);
      assert.equal(r.suggestedTrackerUpdate, 'Interview', JSON.stringify(r));
    });
  }
}

test('a condition in the receipt does not hide the invitation after it', () => {
  const body = `${LATER[0]} Good news: we would like to schedule an interview with you.`;
  for (const from of SENDERS) assert.equal(classify(from, body).type, 'Interview');
});

test('an invitation in the subject outranks a condition in the body', () => {
  const r = classify(SENDERS[0], 'If selected after this call, you will be invited to an onsite interview.', 'Interview invitation: Data Analyst');
  assert.equal(r.type, 'Interview', JSON.stringify(r));
});

test('a caller\u2019s interview signal still decides', () => {
  const r = classifyReply({ from: SENDERS[0], subject: 'Your application', body_snippet: LATER[0], signal: 'interview_invite' });
  assert.equal(r.type, 'Interview');
});

test('the evidence pass does not count it as a direct invitation', () => {
  assert.equal(inviteEvidence({ subject: 'Your application', text: LATER[0], from: SENDERS[1] }).direct, false);
  assert.equal(inviteEvidence({ subject: 'Your application', text: INVITED[0], from: SENDERS[1] }).direct, true);
});

test('a long reply full of conditions stays fast', () => {
  const started = Date.now();
  classify(SENDERS[0], `${LATER[0]} `.repeat(2000));
  assert.ok(Date.now() - started < 3000);
});
