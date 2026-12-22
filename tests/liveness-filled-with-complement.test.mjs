// tests/liveness-filled-with-complement.test.mjs — the words after "filled
// with" decide whether a posting is closed: a hire notice names who filled the
// role, live copy describes the work. Read by a short function over the words
// instead of a nested-lookahead guard (santifer on #9675, inviting this as its
// own PR).
//
// Run: node --test tests/liveness-filled-with-complement.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLiveness } from '../liveness-core.mjs';

const URL = 'https://careers.example.com/job/123';
const FILLER = '\nWe build reliable systems and are looking for engineers to join our team for many years with great benefits, flexible hours and lots of growth. '.repeat(3);
const NOW = new Date('2026-12-21T12:00:00Z');

const classify = (body) =>
  classifyLiveness({ status: 200, requestedUrl: URL, finalUrl: URL, bodyText: `Senior Engineer\n${body}${FILLER}`, applyControls: ['Apply now'], now: NOW }).result;

test('a hire notice keeps closing the posting, however the phrase is built', () => {
  for (const body of [
    'This posting has been filled.',
    'The position has been filled.',
    'The vacancy was filled with an internal candidate.',
    'The vacancy was filled with a highly experienced internal candidate.',
    'The role was filled with an external hire.',
    'The vacancy was filled with shortlisted candidates.',
    'The role was filled with two candidates.',
    'The vacancy was filled, with an internal candidate.',
    'This posting has been filled with the successful applicant.',
  ]) {
    assert.equal(classify(body), 'expired', body);
  }
});

test('live copy about what fills the role is not a closure', () => {
  for (const body of [
    'This role is filled with opportunities to learn.',
    'The position is filled with people who care about the product.',
    'This role is filled, with opportunities to learn.',
    'The team is filled with enthusiasm for the product.',
    'The role is filled with a lot of opportunity.',
    'The posting is filled with applications from candidates.',
  ]) {
    assert.equal(classify(body), 'active', body);
  }
});

test('a hire noun has to head the phrase, not sit behind a preposition', () => {
  // "opportunities for candidates" and "a place where candidates grow" are the
  // work, not a hire: the person noun is not the head of the phrase.
  assert.equal(classify('This role is filled with opportunities for candidates to learn.'), 'active');
  assert.equal(classify('The role is filled with a place where candidates grow.'), 'active');
  // The same noun as the head of the phrase is a hire.
  assert.equal(classify('The role is filled with candidates for the January intake.'), 'expired');
});
