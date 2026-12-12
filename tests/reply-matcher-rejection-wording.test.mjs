// tests/reply-matcher-rejection-wording.test.mjs — a rejection that opens with
// "Thank you for applying" is a rejection, not a receipt.
//
// classifyReply() had its own short list of rejection phrases. Without "decided
// to move forward with other candidates" and similar, the opening line decided
// and the email came out as an Auto-confirmation with no tracker update.
// invite-match.mjs already knew these phrases; both now read one list.
//
// Run: node --test tests/reply-matcher-rejection-wording.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyReply } from '../reply-matcher.mjs';
import { REJECTION_PHRASES_STRONG, classifyEmail } from '../invite-match.mjs';

const reply = (body) => classifyReply({
  from: 'jobs@acme.example', subject: 'Your application to Acme', body_snippet: body, signal: null,
});

test('a polite rejection suggests Rejected', () => {
  const result = reply('Thank you for applying to the Backend Engineer role at Acme. '
    + 'After careful consideration, we have decided to move forward with other candidates.');
  assert.equal(result.type, 'Rejected');
  assert.equal(result.suggestedTrackerUpdate, 'Rejected');
  assert.ok(result.evidence.includes('decided to move forward with other candidates'));
});

test('every strong phrase invite-match.mjs reads as a rejection is one here too', () => {
  assert.ok(REJECTION_PHRASES_STRONG.length > 0);
  for (const phrase of REJECTION_PHRASES_STRONG) {
    const body = `Thank you for applying. At this time, ${phrase}.`;
    assert.equal(classifyEmail(body).classification, 'rejection', phrase);
    assert.equal(reply(body).type, 'Rejected', phrase);
  }
});

test('a plain receipt is still an Auto-confirmation', () => {
  const result = reply('Thank you for applying to Acme. We will review your application and '
    + 'contact you if we decide to move forward.');
  assert.equal(result.type, 'Auto-confirmation');
  assert.equal(result.suggestedTrackerUpdate, 'none');
});

test('an invite is still an Interview', () => {
  const result = reply('Thank you for applying. We have decided to move forward with your application '
    + 'and would like to invite you to interview on December 8, 2026 at 2:00 PM.');
  assert.equal(result.type, 'Interview');
});
