// classifyReply types a reply as Rejected or Offer only on wording that supports
// it, and sends ambiguous offer wording to review (#9082).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyReply, splitSentences } from '../reply-matcher.mjs';
import { classifyEmail } from '../invite-match.mjs';

test('classifyReply - a bare "unfortunately" is not a rejection (#9082)', () => {
  // An interview invite that apologizes for a taken slot stays an Interview.
  const invite = classifyReply({
    from: 'recruiting@acme.com',
    subject: 'Interview invitation: Backend Engineer',
    body_snippet: 'Thanks for your time so far. Unfortunately the 3pm slot is taken, can you do Thursday?',
  });
  assert.equal(invite.type, 'Interview');
  assert.equal(invite.suggestedTrackerUpdate, 'Interview');
  assert.ok(!invite.evidence.includes('unfortunately'));

  // An offer that mentions a delay stays an Offer.
  const offer = classifyReply({
    from: 'people@acme.com',
    subject: 'Your offer letter',
    body_snippet: 'We are pleased to offer you the role. Unfortunately our HR system is down, so the signed copy follows Monday.',
  });
  assert.equal(offer.type, 'Offer');
  assert.equal(offer.suggestedTrackerUpdate, 'Offer');

  // "Unfortunately" next to real rejection wording is still a rejection.
  const rejection = classifyReply({
    from: 'careers@acme.com',
    subject: 'Your application to Acme',
    body_snippet: 'Unfortunately, we have decided to move forward with other candidates.',
  });
  assert.equal(rejection.type, 'Rejected');
  assert.equal(rejection.suggestedTrackerUpdate, 'Rejected');
  assert.ok(rejection.evidence.includes('decided to move forward with other candidates'));

  // Two corroborating phrases about a missed call are not a rejection.
  const missedCall = classifyReply({
    from: 'recruiting@acme.com',
    subject: 'Acme Backend Engineer',
    body_snippet: 'We regret to inform you that our previous attempt to reach you was not successful. We would like to invite you to interview.',
  });
  assert.equal(missedCall.type, 'Interview');
  assert.equal(missedCall.suggestedTrackerUpdate, 'Interview');

  // An offer that will not come is a rejection, however it is worded.
  for (const body of [
    'Unfortunately, we regret to inform you that we will not be sending an offer letter.',
    'Unfortunately, we regret to inform you that we will not be extending you an offer letter.',
    'We will not be sending you an offer letter.',
    'We cannot extend an offer at this time.',
    'We are unable to extend an offer letter.',
    'We are not able to make you an offer.',
    'We are not going to send you an offer.',
    'We are not in a position to extend an offer.',
    'Unfortunately, we cannot currently extend an offer letter.',
    'We will not now be sending you an offer letter.',
    'Unfortunately, we won\u2019t be sending you an offer letter.',
    'Unfortunately, we will not be extending an offer, as decided by our hiring committee.',
    'Through no fault of yours, we cannot extend an offer, a decision made by the marketing team.',
    'We cannot send you an offer letter by email. We will not be extending you an offer letter.',
  ]) {
    const noOffer = classifyReply({ from: 'careers@acme.com', subject: 'Your application to Acme', body_snippet: body });
    assert.equal(noOffer.type, 'Rejected', body);
    assert.equal(noOffer.suggestedTrackerUpdate, 'Rejected', body);
  }

  // A negation outside the offer's own sentence leaves it an offer.
  for (const body of [
    'We are pleased to extend you an offer; your offer letter is attached.',
    'We are not only pleased to extend you an offer; your offer letter is attached.',
    'We are pleased to offer you the role. Unfortunately our HR system is not working today.',
    'Please return your signed offer letter no later than Friday.',
    'Your offer letter is attached. no action is required until Monday.',
    'We are pleased to offer you the role at Acme Inc. Our HR system is not working today.',
  ]) {
    const offer = classifyReply({ from: 'careers@acme.com', subject: 'Your offer letter', body_snippet: body });
    assert.equal(offer.type, 'Offer', body);
  }

  // Any other negation in the offer's sentence is ambiguous: review, don't propose.
  for (const body of [
    "We can't wait to send you an offer letter.",
    'We will not, at this stage, be sending an offer letter.',
    'There is no job offer we would not reconsider.',
    'Unfortunately, we will not, at this stage,\nbe sending an offer letter.',
    'Unfortunately, there is no job offer for you.',
    'Unfortunately, no later job offer will be made.',
    'Unfortunately, we are not able to, per U.S. policy, send you an offer letter.',
  ]) {
    const unclear = classifyReply({ from: 'careers@acme.com', subject: 'Your application to Acme', body_snippet: body });
    assert.equal(unclear.type, 'Unknown', body);
    assert.equal(unclear.suggestedTrackerUpdate, 'Needs Review', body);
  }

  // A limit on how or when the offer is sent is not a refusal.
  for (const body of [
    'We cannot send you an offer letter by email. Your job offer is available in the portal.',
    'We cannot extend an offer until your references are checked.',
    'We cannot send you an offer letter by the end of the week.',
    'We are unable to send an offer letter through our portal.',
    'We cannot send you an offer letter by next Friday.',
    'We cannot send you an offer letter by the 25th.',
    'We cannot send you an offer letter by the end of this month.',
  ]) {
    const limited = classifyReply({ from: 'careers@acme.com', subject: 'Your application to Acme', body_snippet: body });
    assert.equal(limited.suggestedTrackerUpdate, 'Needs Review', body);
  }

  // A refusal under a condition has not happened, so a person decides.
  for (const body of [
    'If we are unable to extend an offer, we will let you know.',
    'Should we be unable to extend an offer, you will hear from us.',
    'If we are not able to make you an offer, we will keep your details.',
    'Thank you for applying. If we cannot extend an offer, we will keep your application on file.',
  ]) {
    const conditional = classifyReply({ from: 'careers@acme.com', subject: 'Your application to Acme', body_snippet: body });
    assert.equal(conditional.type, 'Unknown', body);
    assert.equal(conditional.suggestedTrackerUpdate, 'Needs Review', body);
  }

  // A plain refusal still decides it, beside a conditional one or after "should".
  for (const body of [
    'If we are unable to extend an offer, we will let you know. We cannot make you an offer.',
    'You should know that we cannot make you an offer.',
    'We cannot send you an offer letter by email, and we will not be extending you an offer.',
    'We will not be extending you an offer, but if you reapply we will consider you.',
    'We cannot make you an offer, please let us know if you have questions.',
    'If you have questions, reply here. Unfortunately, you were not selected for this position.',
    'Unfortunately, we cannot extend an offer, but please contact us before Friday.',
    'We cannot extend an offer, so please return your badge by Friday.',
    'If you would like more detail, please call us, and we cannot extend an offer.',
    'If you have questions, feel free to call, but unfortunately we cannot extend an offer.',
    'We looked at whether your profile fits and decided to move forward with other candidates.',
    'If you would like to know why you were not selected for this position, reply to this email.',
    'Please let us know if you have any questions as we have decided to move forward with other candidates.',
    'Please reach out if you have questions because we are pursuing other candidates.',
    'We wanted to tell you whether you were chosen: you were not selected for this position.',
    'If you were hoping to hear sooner we apologize - we have decided to move forward with other candidates.',
  ]) {
    const refused = classifyReply({ from: 'careers@acme.com', subject: 'Your application to Acme', body_snippet: body });
    assert.equal(refused.type, 'Rejected', body);
  }

  const denied = classifyReply({
    from: 'careers@acme.com',
    subject: 'Your application to Acme',
    body_snippet: 'We cannot send you an offer letter by email, but this does not mean we cannot extend an offer.',
  });
  assert.equal(denied.suggestedTrackerUpdate, 'Needs Review');
  const withdrawn = classifyReply({
    from: 'careers@acme.com',
    subject: 'Your application to Acme',
    body_snippet: 'Your job offer has been withdrawn. Please contact us if you have questions about our decision to pursue other candidates.',
  });
  assert.equal(withdrawn.type, 'Rejected');
  const reassured = classifyReply({
    signal: 'none',
    subject: 'Your offer',
    body_snippet: 'Please let us know if you worry we are not pursuing other candidates. Your offer letter is attached.',
  });
  assert.notEqual(reassured.type, 'Rejected');
  const unrelatedDenial = classifyReply({
    signal: 'none',
    subject: 'Your application',
    body_snippet: 'We did not mean to cause confusion but we cannot extend an offer.',
  });
  assert.equal(unrelatedDenial.type, 'Rejected');
  const trailing = classifyReply({ from: 'careers@acme.com', subject: 'Your application to Acme', body_snippet: 'We cannot extend an offer if your references do not check out.' });
  assert.equal(trailing.suggestedTrackerUpdate, 'Needs Review');
  const onFile = classifyReply({
    from: 'careers@acme.com',
    subject: 'Your application to Acme',
    body_snippet: 'Thank you for applying. If you are not selected for this position, we will keep your resume on file.',
  });
  assert.equal(onFile.type, 'Auto-confirmation');
  for (const body of [
    'If we eventually decide that you are not selected for this position, we will keep your resume on file.',
    'If after the final review by our hiring team you are not selected for this position, we will write to you.',
    'If we have decided to move forward with other candidates, you will hear from us.',
    'We cannot send you an offer letter, however, until Monday.',
    `We cannot extend an offer${' '.repeat(301)}until your references are checked.`,
    `We cannot extend an offer for the ${'very '.repeat(80)}senior role until your references are checked.`,
    'If your references and background checks fail, we cannot extend an offer.',
    'If your references, your background check, and your visa fail, we cannot extend an offer.',
    'If your references fail, please understand and accept that we cannot extend an offer.',
    'If you have questions, please call us, but if your references fail we cannot extend an offer.',
    'If you have questions, we cannot extend an offer.',
  ]) {
    const undecided = classifyReply({ from: 'careers@acme.com', subject: 'Your application to Acme', body_snippet: body });
    assert.equal(undecided.suggestedTrackerUpdate, 'Needs Review', body);
  }

  // An upstream offer signal is explicit and still wins.
  assert.equal(classifyReply({ signal: 'offer', body_snippet: "We can't wait to send you an offer letter." }).type, 'Offer');
});

test('a rejection phrase beside a live invitation goes to review', () => {
  for (const body of [
    "We're pursuing other candidates for a different opening, but we'd like to schedule an interview with you.",
    'We have decided to move forward with other candidates for the Senior role, but we would like to invite you to interview for the Staff role.',
  ]) {
    const both = classifyReply({ from: 'hr@acme.com', subject: 'Acme', body_snippet: body });
    assert.equal(both.suggestedTrackerUpdate, 'Needs Review', body);
  }

  const booking = classifyReply({
    from: 'Jane Doe <jane@acme.com>',
    subject: 'Acme',
    body_snippet: 'We are pursuing other candidates for the Senior role. Book your Staff interview here: https://calendly.com/acme/staff',
  });
  assert.equal(booking.suggestedTrackerUpdate, 'Needs Review');

  // Mentioning a past interview, or a possible later one, is still a rejection.
  for (const body of [
    'Thank you for interviewing with us. We have decided to move forward with other candidates.',
    'Thank you for completing the phone screen and the final round interview. We are pursuing other candidates.',
    'We have decided to pursue other candidates. We may invite you to interview for future roles.',
  ]) {
    assert.equal(classifyReply({ from: 'hr@acme.com', subject: 'Interview with Acme', body_snippet: body }).type, 'Rejected', body);
  }
});

test('a negated rejection phrase is not a rejection', () => {
  for (const body of [
    'We are no longer pursuing other candidates. Your offer letter is attached.',
    "We aren't currently pursuing other candidates. Your offer letter is attached.",
    'We will not be pursuing other candidates. Your offer letter is attached.',
  ]) {
    assert.notEqual(classifyEmail(body).classification, 'rejection', body);
    assert.equal(classifyReply({ from: 'people@acme.com', subject: 'Acme', body_snippet: body }).type, 'Offer', body);
  }

  // The same phrase stated plainly elsewhere in the email still counts.
  assert.equal(classifyEmail('We are not pursuing other candidates for role A. For role B we are pursuing other candidates.').phraseStrength, 'strong');
  assert.equal(classifyEmail('We have decided not to move forward.').phraseStrength, 'strong');
});

test('splitSentences keeps abbreviations and wrapped lines, and runs in linear time', () => {
  assert.deepEqual(splitSentences('Your offer letter is attached. no action is needed.'),
    ['Your offer letter is attached', ' no action is needed', '']);
  assert.deepEqual(splitSentences('Not able to, per U.S. policy, e.g. now, send an offer letter'),
    ['Not able to, per U.S. policy, e.g. now, send an offer letter']);
  assert.deepEqual(splitSentences('Join Acme Inc. Our team meets Dr. Smith today.'),
    ['Join Acme Inc', ' Our team meets Dr. Smith today', '']);
  assert.deepEqual(splitSentences('We will not,\nbe sending it.\n\nThanks; bye'),
    ['We will not,\nbe sending it', '', 'Thanks', ' bye']);

  const startedAt = performance.now();
  splitSentences(`${'.'.repeat(200000)} x`);
  splitSentences(`\n${' '.repeat(50)}`.repeat(5000));
  // Quadratic work takes far longer than this; the slack is for a busy machine.
  assert.ok(performance.now() - startedAt < 10000, 'long punctuation and whitespace runs stay linear');
});

test('repeated refusals classify in linear time', () => {
  const startedAt = performance.now();
  for (const text of ['We cannot send an offer by email and ', 'If we cannot send an offer ']) {
    classifyReply({ from: 'hr@acme.com', subject: 'Acme', body_snippet: text.repeat(40000) });
  }
  assert.ok(performance.now() - startedAt < 10000);
});
