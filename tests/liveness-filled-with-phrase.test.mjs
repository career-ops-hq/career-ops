// tests/liveness-filled-with-phrase.test.mjs — "filled with" is read as a noun
// phrase, so a person noun that opens the next clause is not what filled the
// role.
//
// Measured on main @ 025c9f0b: "The role is filled with opportunities, and
// candidates will learn from mentors." and "The position is filled with a
// culture where candidates grow." both came back expired, because the guard
// counted words rather than reading the phrase and a conjunction does not stop
// the count. That expires a live posting whose copy describes the work, which
// is the worse of the two errors: the posting drops out of every later scan.
// The completed hire still has to close ("filled with an internal candidate"),
// so the phrase is read by its head instead of by a window.
//
// Run: node --test tests/liveness-filled-with-phrase.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLiveness } from '../liveness-core.mjs';

const URL = 'https://careers.example.com/job/123';
const FILLER = '\nWe build reliable systems and are looking for engineers to join our team for many years with great benefits, flexible hours and lots of growth. '.repeat(3);
const NOW = new Date('2026-12-21T12:00:00Z');

const classify = (body, applyControls = ['Apply now']) =>
  classifyLiveness({ status: 200, requestedUrl: URL, finalUrl: URL, bodyText: `Senior Engineer\n${body}${FILLER}`, applyControls, now: NOW }).result;

test('a person noun that opens the next clause does not fill the role', () => {
  for (const body of [
    // The comma-and-conjunction list: "candidates" belongs to the second clause.
    'The role is filled with opportunities, and candidates will learn from mentors.',
    'The role is filled with opportunities, and candidates will be mentored by senior engineers.',
    'The position is filled with a culture where candidates grow.',
    'This role is filled with great benefits and candidates will learn a lot.',
    'The role is filled with real ownership, and applicants hear back within a week.',
  ]) {
    assert.equal(classify(body), 'active', body);
  }
});

test('a completed hire that names who filled it still closes the posting', () => {
  for (const body of [
    'The vacancy was filled with an internal candidate.',
    'The vacancy was filled with a highly experienced internal candidate.',
    'The role was filled with an external hire.',
    'The vacancy was filled with shortlisted candidates.',
    'The vacancy was filled with an internal, experienced candidate.',
    'The vacancy was filled with 40 candidates.',
    'This posting has been filled.',
    'The position has been filled.',
  ]) {
    assert.equal(classify(body), 'expired', body);
  }
});

test('the description is still read when the phrase ends before a person noun', () => {
  for (const body of [
    'This role is filled with opportunities to learn.',
    'The position is filled with people who care about the product.',
    'This role is filled with opportunities for candidates to learn.',
    'This role is filled with a passion for mentoring candidates.',
    'This role is filled with challenges. Candidates should apply.',
    // A page writes the stop in its own element, so the text arrives with a
    // space in front of it (review on #9738).
    'This role is filled with challenges . Candidates should apply.',
    // The stop can also be glued to the next word.
    'This role is filled with challenges .Candidates should apply.',
    'The role is filled with challenges .Candidates should apply.',
  ]) {
    assert.equal(classify(body), 'active', body);
  }
});

test('a person noun written against punctuation is still the person who filled it', () => {
  for (const body of [
    // HR boilerplate writes the plural as "(s)".
    'The vacancy was filled with an internal candidate(s).',
    'The vacancy was filled with candidate(s) from the internal pool.',
    // A dash against the noun does not move it into another clause.
    'The position was filled with an internal candidate—thank you for your interest.',
    'The position was filled with an internal candidate—and we thank you for applying.',
  ]) {
    assert.equal(classify(body), 'expired', body);
  }
});

test('a conjunction inside the noun phrase coordinates its modifiers', () => {
  // Review on #9738: "and" ended the phrase, so a completed hire that names the
  // person with two coordinated adjectives read active where main closed it.
  for (const body of [
    'The vacancy was filled with an experienced and qualified candidate.',
    'The vacancy was filled with a highly qualified and experienced candidate.',
    'The role was filled with an internal and experienced hire.',
  ]) {
    assert.equal(classify(body), 'expired', body);
  }
  // Without a determiner the conjunction joins two statements, not two adjectives.
  assert.equal(classify('The role is filled with great benefits and candidates will learn a lot.'), 'active');
  assert.equal(classify('The role is filled with opportunities, and candidates will learn from mentors.'), 'active');
  // One conjunction joins the modifiers; a second one opens a new clause.
  assert.equal(classify('The role is filled with an exciting and varied workload and candidates will learn from mentors.'), 'active');
  // The determiner rule leaves this completed hire reading active. Its shape is
  // the same as "great benefits and good candidates will learn", and the reader
  // has no word-class rule to tell "qualified" from "benefits"; reading it as a
  // description keeps a live posting in the scan, which is the cheaper error.
  assert.equal(classify('The position has been filled with highly qualified and experienced candidates.'), 'active');
  // A third coordinated adjective is the same ambiguity: allowing the second
  // conjunction through would also let "an exciting and varied workload and
  // candidates will learn" expire.
  assert.equal(classify('The vacancy was filled with an experienced and qualified and motivated candidate.'), 'active');
});

test('the predicate the pattern matched is the one read, not an earlier filled', () => {
  // Review on #9738: a wide pattern starts at an earlier job noun, so the first
  // "filled" in the match was the descriptive one and the closure it matched was
  // thrown away.
  for (const body of [
    'The job is filled with opportunities; it has been filled.',
    'The job is filled with opportunities, it has been filled.',
    'The role is filled with opportunities and it has been filled.',
    // A "filled" inside another clause is not the predicate that matched.
    'The job, filled with opportunities, is no longer open.',
  ]) {
    assert.equal(classify(body), 'expired', body);
  }
});

test('a dash that opens a new clause ends the phrase', () => {
  for (const body of [
    'The role is filled with opportunities—candidates will learn from mentors.',
    'The role is filled with opportunities, and candidates will learn from mentors—apply now.',
    'This role is filled with real ownership—applicants hear back within a week.',
  ]) {
    assert.equal(classify(body), 'active', body);
  }
});

test('a token that ends in a long punctuation run is trimmed in linear time', () => {
  // Review on #9738: the suffix regex retried the run from every position inside
  // it, so the work grew with the square of the token.
  const time = (run) => {
    const body = `The role is filled with x${'-'.repeat(run)}x.`;
    const started = performance.now();
    classify(body);
    return performance.now() - started;
  };
  const small = Math.max(time(4000), 1);
  const large = time(16000);
  assert.ok(large / small < 10, `punctuation trim scaled superlinearly: ${Math.round(small)} ms for 4000, ${Math.round(large)} ms for 16000`);
});

test('a page full of descriptions is read in linear time', () => {
  // Review on #9738: every skipped description tokenized the rest of the page.
  const time = (repeats) => {
    const body = 'The role is filled with opportunities, and candidates will learn from mentors. '.repeat(repeats);
    const started = performance.now();
    classify(body);
    return performance.now() - started;
  };
  const small = Math.max(time(400), 1);
  const large = time(1600);
  // Four times the copy may take four times as long, not sixteen.
  assert.ok(large / small < 10, `phrase scan scaled superlinearly: ${Math.round(small)} ms for 400 descriptions, ${Math.round(large)} ms for 1600`);
});
