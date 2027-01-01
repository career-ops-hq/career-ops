// tests/liveness-channel-removal-prose-deadline.test.mjs — CodeRabbit round 4 on
// #8339: a channel-qualified removal notice is not a closed posting, and a
// related-jobs phrase in ordinary prose must not hide the posting's own
// deadline.
//
// HARD_EXPIRED_PATTERNS runs before the apply-control check, so "This posting
// was removed from Indeed; applications remain open here" read as expired and
// scan --verify wrote the live posting to scan-history as skipped_expired.
// And genericDeadlinePassed cut the scan at the first "similar jobs", even
// mid-sentence, so a posting that mentioned similar jobs before its own
// "Application deadline: ..." kept a passed deadline from closing it. The
// labelled read only applies where the page offers no apply control (#8339).
//
// Run:  node --test tests/liveness-channel-removal-prose-deadline.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLiveness } from '../liveness-core.mjs';

const URL = 'https://careers.example.com/job/123';
const PAD = 'You will build data pipelines and own their on-call rotation. '.repeat(6);
const classify = (text, applyControls = ['Apply now']) =>
  classifyLiveness({ status: 200, requestedUrl: URL, finalUrl: URL, bodyText: `${PAD}\n${text}`, applyControls });

test('removal or closure limited to another channel is not expired', () => {
  for (const text of [
    'This posting was removed from Indeed; applications remain open here.',
    'This posting has been removed from LinkedIn, but is still open on our careers page.',
    'This opening was removed via the old ATS; use the button below.',
    'This listing is closed on Monster; we are still hiring here.',
    'This vacancy has been filled through another channel; this req stays open.',
    'This advert expired from the aggregator feed; apply below.',
  ]) {
    assert.equal(classify(text).result, 'active', text);
  }
});

test('an unqualified removal or closure still reads as expired', () => {
  for (const text of [
    'This posting was removed',
    'This posting has been removed.',
    'This listing is closed',
    'This vacancy has been filled',
    'This posting is expired',
    // A date reading is genuine closure copy, not a channel notice.
    'This posting was closed on 10 June 2020',
  ]) {
    const v = classify(text, []);
    assert.equal(v.result, 'expired', text);
  }
});

test('a related-jobs phrase in prose does not hide the posting deadline', () => {
  for (const text of [
    'Unlike similar jobs, this one closes soon.\nApplication deadline: 10 June 2020',
    'We also hire for similar jobs across teams.\nClosing date: 10 June 2020',
  ]) {
    // No apply control: the labelled date is the only evidence there is.
    const v = classify(text, []);
    assert.equal(v.result, 'expired', text);
    assert.equal(v.code, 'deadline_passed', text);
    // With a live Apply control the same date no longer closes the posting:
    // the labelled read sits below the apply-control check (#8339).
    assert.equal(classify(text).result, 'active', text);
  }
});

test('a labelled date under a real related-jobs heading still says nothing', () => {
  for (const text of [
    'Similar jobs\nClosing date: 10 June 2020',
    'You might also like\nClosing date: 10.06.2020',
  ]) {
    assert.equal(classify(text).result, 'active', text);
  }
});

test('a closure dated in ISO numerics reads as expired, a channel stays active', () => {
  for (const text of [
    'This posting was closed on 2020-06-10',
    'closed on 2020-06-10',
  ]) {
    const v = classify(text, []);
    assert.equal(v.result, 'expired', text);
  }
  for (const text of [
    'This listing is closed on Monster; we are still hiring here.',
    'It will be closed on 2027-06-10; apply before then.',
  ]) {
    assert.notEqual(classify(text).result, 'expired', text);
  }
});

test('a dated closure of another subject or a future closure with an adverb stays active', () => {
  for (const text of [
    'Our office was closed on 2026-11-26 for maintenance. Applications remain open.',
    'Our office was closed on 26 November for maintenance. Applications remain open.',
    'The branch was closed on Nov 26 for the holiday.',
    'Our Series B funding round closed on May 15.',
    'Our warehouse was closed on Nov 26.',
    'Our campuses were closed on 2026-11-26.',
    'Our offices across North America and Western Europe were closed on 2026-11-26.',
    'Our office in St. Louis was closed on 2026-11-26.',
    'Holiday schedule: Closed on Dec 25.',
    'Customer support will remain closed on Dec 25.',
    'Applications will be officially closed on 2027-01-31.',
    'Applications will be kept closed on 2027-01-31.',
  ]) {
    assert.notEqual(classify(text, ['Apply now']).result, 'expired', text);
  }
  assert.equal(classify('This posting was closed on 2020-06-10', []).result, 'expired');
  assert.equal(classify('9 applications    Posted 27 Oct 2025    Closed on 26 Nov 2025', []).result, 'expired');
});
